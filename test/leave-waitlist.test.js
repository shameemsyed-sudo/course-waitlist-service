import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ErrorCode, LearnerStatus, Outcome } from '../src/index.js';
import { OFFERING_ID, setup } from './helpers.js';

function setupFull(waitlisted = ['b', 'c', 'd']) {
  const ctx = setup({ capacity: 1, eligible: ['a', ...waitlisted, 'z'], latencyMs: 0 });
  const leave = (id) => ctx.service.leaveWaitlist({ offeringId: OFFERING_ID, learnerId: id });
  return { ...ctx, leave };
}

test('waitlisted learner leaves; learners behind move up; no seat change', async () => {
  const { enroll, leave, service, status } = setupFull();
  for (const id of ['a', 'b', 'c', 'd']) await enroll(id);

  const r = await leave('c');
  assert.equal(r.ok, true);
  assert.equal(r.value.outcome, Outcome.LEFT_WAITLIST);
  assert.equal(r.value.previousPosition, 2);
  assert.equal(r.value.waitlistLength, 2);
  assert.deepEqual(service.snapshot().waitlist, ['b', 'd']);
  assert.deepEqual(service.snapshot().enrolled, ['a']);
  assert.equal(service.getStatus({ offeringId: OFFERING_ID, learnerId: 'd' }).value.waitlistPosition, 2);
  assert.equal(status('c'), LearnerStatus.LEFT_WAITLIST);
});

test('a learner who left is never promoted on a later drop', async () => {
  const { enroll, drop, leave, service } = setupFull();
  for (const id of ['a', 'b', 'c', 'd']) await enroll(id);
  await leave('b');
  const r = await drop('a');
  assert.equal(r.value.promotedLearnerId, 'c');
  assert.deepEqual(r.value.skipped, []); // b was removed, not skipped
  assert.deepEqual(service.snapshot().waitlist, ['d']);
});

test('duplicate leave is ALREADY_LEFT_WAITLIST and changes nothing', async () => {
  const { enroll, leave, service } = setupFull();
  for (const id of ['a', 'b', 'c']) await enroll(id);
  await leave('b');
  const before = service.snapshot();
  const r = await leave('b');
  assert.equal(r.error.code, ErrorCode.ALREADY_LEFT_WAITLIST);
  assert.deepEqual(service.snapshot(), before);
});

test('enrolled learner cannot leaveWaitlist (must drop instead)', async () => {
  const { enroll, leave, service } = setupFull();
  for (const id of ['a', 'b']) await enroll(id);
  const r = await leave('a');
  assert.equal(r.error.code, ErrorCode.NOT_WAITLISTED);
  assert.equal(r.error.details.currentStatus, LearnerStatus.ENROLLED);
  assert.deepEqual(service.snapshot().enrolled, ['a']);
});

test('dropped, never-joined, and unknown learners get explicit errors', async () => {
  const { enroll, drop, leave } = setupFull();
  await enroll('a');
  await drop('a');
  assert.equal((await leave('a')).error.code, ErrorCode.NOT_WAITLISTED);
  assert.equal((await leave('z')).error.code, ErrorCode.NOT_WAITLISTED);
  assert.equal((await leave('ghost')).error.code, ErrorCode.UNKNOWN_LEARNER);
});

test('invalid request and unknown offering are rejected', async () => {
  const { service } = setupFull();
  assert.equal((await service.leaveWaitlist({ offeringId: OFFERING_ID })).error.code, ErrorCode.INVALID_REQUEST);
  assert.equal((await service.leaveWaitlist({ offeringId: 'NOPE', learnerId: 'b' })).error.code, ErrorCode.UNKNOWN_OFFERING);
});

test('drop on a learner who left the waitlist is NOT_ENROLLED (does not reach promotion)', async () => {
  const { enroll, drop, leave, service } = setupFull();
  for (const id of ['a', 'b', 'c']) await enroll(id);
  await leave('b');
  const before = service.snapshot();
  const r = await drop('b');
  assert.equal(r.error.code, ErrorCode.NOT_ENROLLED);
  assert.equal(r.error.details.currentStatus, LearnerStatus.LEFT_WAITLIST);
  assert.deepEqual(service.snapshot(), before);
});

test('a learner who left can re-join, at the back of the queue', async () => {
  const { enroll, leave, service, status } = setupFull();
  for (const id of ['a', 'b', 'c']) await enroll(id);
  await leave('b');
  const r = await enroll('b');
  assert.equal(r.value.outcome, Outcome.WAITLISTED);
  assert.deepEqual(service.snapshot().waitlist, ['c', 'b']);
  assert.equal(status('b'), LearnerStatus.WAITLISTED);
});

test('concurrent leave + drop: the leaver is never promoted, exactly one learner is promoted', async () => {
  const ctx = setup({ capacity: 1, eligible: ['a', 'b', 'c'], latencyMs: () => Math.floor(Math.random() * 5) });
  const leave = (id) => ctx.service.leaveWaitlist({ offeringId: OFFERING_ID, learnerId: id });
  for (const id of ['a', 'b', 'c']) await ctx.enroll(id);

  // Requests arrive leave-first, so the FIFO lock applies the leave before the drop.
  const [leaveResults, dropResult] = await Promise.all([
    Promise.all([leave('b'), leave('b'), leave('b')]),
    ctx.drop('a'),
  ]);
  assert.equal(leaveResults.filter((r) => r.ok).length, 1);
  assert.ok(leaveResults.filter((r) => !r.ok).every((r) => r.error.code === ErrorCode.ALREADY_LEFT_WAITLIST));
  assert.equal(dropResult.value.promotedLearnerId, 'c');
  assert.deepEqual(ctx.service.snapshot().enrolled, ['c']);
  assert.deepEqual(ctx.service.snapshot().waitlist, []);
  ctx.offering.assertInvariants();
});
