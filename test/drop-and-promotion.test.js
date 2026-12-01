import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ErrorCode, LearnerStatus, Outcome, SkipReason } from '../src/index.js';
import { PREREQ, setup } from './helpers.js';

test('drop with an empty waitlist frees the seat', async () => {
  const { enroll, drop, service } = setup({ capacity: 2, eligible: ['a'] });
  await enroll('a');
  const r = await drop('a');
  assert.equal(r.value.outcome, Outcome.DROPPED);
  assert.equal(r.value.promotedLearnerId, null);
  assert.equal(service.snapshot().enrolledCount, 0);
});

test('drop promotes the waitlist head (FIFO)', async () => {
  const { enroll, drop, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c'] });
  await enroll('a');
  await enroll('b');
  await enroll('c');
  const r = await drop('a');
  assert.equal(r.value.promotedLearnerId, 'b');
  assert.deepEqual(r.value.skipped, []);
  assert.deepEqual(service.snapshot().enrolled, ['b']);
  assert.deepEqual(service.snapshot().waitlist, ['c']);
});

test('promotion skips and removes waitlisted learners who lost eligibility', async () => {
  const { enroll, drop, learners, service, status } = setup({ capacity: 1, eligible: ['a', 'b', 'c', 'd', 'e'] });
  for (const id of ['a', 'b', 'c', 'd', 'e']) await enroll(id);
  learners.revokeCompletion('b', PREREQ); // prerequisite revoked
  learners.removeLearner('c');            // learner record deleted

  const r = await drop('a');
  assert.equal(r.value.promotedLearnerId, 'd');
  assert.deepEqual(r.value.skipped.map((s) => [s.learnerId, s.reason]), [
    ['b', SkipReason.PREREQUISITES_NOT_MET],
    ['c', SkipReason.UNKNOWN_LEARNER],
  ]);
  assert.deepEqual(service.snapshot().enrolled, ['d']);
  assert.deepEqual(service.snapshot().waitlist, ['e']);
  assert.equal(status('b'), LearnerStatus.NONE);
});

test('if every waitlisted learner is ineligible, queue empties and seat stays free', async () => {
  const { enroll, drop, learners, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c'] });
  for (const id of ['a', 'b', 'c']) await enroll(id);
  learners.revokeCompletion('b', PREREQ);
  learners.revokeCompletion('c', PREREQ);

  const r = await drop('a');
  assert.equal(r.value.promotedLearnerId, null);
  assert.equal(r.value.skipped.length, 2);
  assert.deepEqual(service.snapshot().waitlist, []);
  assert.equal(service.snapshot().enrolledCount, 0);
});

test('a skipped learner may re-enroll once eligible again (goes to the back)', async () => {
  const { enroll, drop, learners, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c', 'd'] });
  for (const id of ['a', 'b', 'c', 'd']) await enroll(id);
  learners.revokeCompletion('b', PREREQ);
  await drop('a'); // skips b, promotes c
  learners.recordCompletion('b', PREREQ);
  const r = await enroll('b');
  assert.equal(r.value.outcome, Outcome.WAITLISTED);
  assert.deepEqual(service.snapshot().waitlist, ['d', 'b']);
});

test('dropping a waitlisted learner is NOT_ENROLLED and leaves the queue intact', async () => {
  const { enroll, drop, service } = setup({ capacity: 1, eligible: ['a', 'b'] });
  await enroll('a');
  await enroll('b');
  const r = await drop('b');
  assert.equal(r.error.code, ErrorCode.NOT_ENROLLED);
  assert.equal(r.error.details.currentStatus, LearnerStatus.WAITLISTED);
  assert.deepEqual(service.snapshot().waitlist, ['b']);
});

test('dropping a known but never-enrolled learner is NOT_ENROLLED', async () => {
  const { drop } = setup({ eligible: ['a'] });
  assert.equal((await drop('a')).error.code, ErrorCode.NOT_ENROLLED);
});

test('dropping an unknown learner is UNKNOWN_LEARNER', async () => {
  const { drop } = setup();
  assert.equal((await drop('ghost')).error.code, ErrorCode.UNKNOWN_LEARNER);
});

test('duplicate drop is ALREADY_DROPPED and does not promote a second learner', async () => {
  const { enroll, drop, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c'] });
  for (const id of ['a', 'b', 'c']) await enroll(id);
  await drop('a');
  const before = service.snapshot();
  const r = await drop('a');
  assert.equal(r.error.code, ErrorCode.ALREADY_DROPPED);
  assert.deepEqual(service.snapshot(), before);
});

test('a dropped learner can re-enroll', async () => {
  const { enroll, drop, status } = setup({ capacity: 1, eligible: ['a'] });
  await enroll('a');
  await drop('a');
  const r = await enroll('a');
  assert.equal(r.value.outcome, Outcome.ENROLLED);
  assert.equal(status('a'), LearnerStatus.ENROLLED);
});

test('directory failure mid-promotion aborts the whole drop with no state change', async () => {
  const { enroll, drop, learners, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c'] });
  for (const id of ['a', 'b', 'c']) await enroll(id);
  learners.revokeCompletion('b', PREREQ); // b would be skipped...
  const original = learners.getLearner.bind(learners);
  learners.getLearner = async (id) => {   // ...then c's lookup fails
    if (id === 'c') throw new Error('timeout');
    return original(id);
  };
  const before = service.snapshot();
  const r = await drop('a');
  assert.equal(r.error.code, ErrorCode.DEPENDENCY_FAILURE);
  assert.deepEqual(service.snapshot(), before); // a still enrolled, b still queued
});
