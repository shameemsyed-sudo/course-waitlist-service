import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CourseOffering, ErrorCode, LearnerStatus, Outcome } from '../src/index.js';
import { OFFERING_ID, setup } from './helpers.js';

test('enrolls eligible learners while seats are free', async () => {
  const { enroll, service } = setup({ capacity: 2, eligible: ['a', 'b'] });
  const r1 = await enroll('a');
  const r2 = await enroll('b');
  assert.equal(r1.ok, true);
  assert.equal(r1.value.outcome, Outcome.ENROLLED);
  assert.equal(r2.value.enrolledCount, 2);
  assert.deepEqual(service.snapshot().enrolled, ['a', 'b']);
});

test('waitlists eligible learners in FIFO order once full', async () => {
  const { enroll, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c'] });
  await enroll('a');
  const rb = await enroll('b');
  const rc = await enroll('c');
  assert.equal(rb.value.outcome, Outcome.WAITLISTED);
  assert.equal(rb.value.waitlistPosition, 1);
  assert.equal(rc.value.waitlistPosition, 2);
  assert.deepEqual(service.snapshot().waitlist, ['b', 'c']);
});

test('rejects ineligible learner immediately when seats are free', async () => {
  const { enroll, service } = setup({ capacity: 2, ineligible: ['x'] });
  const r = await enroll('x');
  assert.equal(r.ok, false);
  assert.equal(r.error.code, ErrorCode.PREREQUISITES_NOT_MET);
  assert.deepEqual(r.error.details.missingCourseIds, ['CS101']);
  assert.equal(service.snapshot().enrolledCount, 0);
});

test('rejects ineligible learner instead of waitlisting when full', async () => {
  const { enroll, service } = setup({ capacity: 1, eligible: ['a'], ineligible: ['x'] });
  await enroll('a');
  const r = await enroll('x');
  assert.equal(r.error.code, ErrorCode.PREREQUISITES_NOT_MET);
  assert.deepEqual(service.snapshot().waitlist, []);
});

test('duplicate enroll of an enrolled learner is rejected without changing state', async () => {
  const { enroll, service } = setup({ capacity: 2, eligible: ['a'] });
  await enroll('a');
  const before = service.snapshot();
  const r = await enroll('a');
  assert.equal(r.error.code, ErrorCode.ALREADY_ENROLLED);
  assert.deepEqual(service.snapshot(), before);
});

test('duplicate enroll of a waitlisted learner is rejected and keeps their position', async () => {
  const { enroll, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c'] });
  await enroll('a');
  await enroll('b');
  await enroll('c');
  const r = await enroll('b');
  assert.equal(r.error.code, ErrorCode.ALREADY_WAITLISTED);
  assert.equal(r.error.details.waitlistPosition, 1);
  assert.deepEqual(service.snapshot().waitlist, ['b', 'c']);
});

test('unknown learner and unknown offering are explicit errors', async () => {
  const { enroll, service } = setup();
  assert.equal((await enroll('ghost')).error.code, ErrorCode.UNKNOWN_LEARNER);
  const r = await service.enroll({ offeringId: 'NOPE', learnerId: 'a' });
  assert.equal(r.error.code, ErrorCode.UNKNOWN_OFFERING);
});

test('malformed requests return INVALID_REQUEST', async () => {
  const { service } = setup();
  for (const bad of [null, undefined, 42, {}, { offeringId: OFFERING_ID }, { offeringId: OFFERING_ID, learnerId: '  ' }]) {
    const r = await service.enroll(bad);
    assert.equal(r.error.code, ErrorCode.INVALID_REQUEST, `for ${JSON.stringify(bad)}`);
  }
});

test('directory failure during enroll returns DEPENDENCY_FAILURE and changes nothing', async () => {
  const directory = { getLearner: async () => { throw new Error('directory down'); } };
  const offering = new CourseOffering({ id: OFFERING_ID, courseId: 'CS201', maxCapacity: 1 });
  const { EnrollmentService } = await import('../src/index.js');
  const service = new EnrollmentService({ offering, learnerDirectory: directory });
  const r = await service.enroll({ offeringId: OFFERING_ID, learnerId: 'a' });
  assert.equal(r.error.code, ErrorCode.DEPENDENCY_FAILURE);
  assert.equal(service.snapshot().enrolledCount, 0);
});

test('getStatus reports each lifecycle state', async () => {
  const { enroll, drop, status } = setup({ capacity: 1, eligible: ['a', 'b'] });
  assert.equal(status('a'), LearnerStatus.NONE);
  await enroll('a');
  await enroll('b');
  assert.equal(status('a'), LearnerStatus.ENROLLED);
  assert.equal(status('b'), LearnerStatus.WAITLISTED);
  await drop('a');
  assert.equal(status('a'), LearnerStatus.DROPPED);
  assert.equal(status('b'), LearnerStatus.ENROLLED);
});

test('offering config is validated', () => {
  assert.throws(() => new CourseOffering({ id: 'o', courseId: 'c', maxCapacity: 0 }), RangeError);
  assert.throws(() => new CourseOffering({ id: 'o', courseId: 'c', maxCapacity: 1.5 }), RangeError);
  assert.throws(() => new CourseOffering({ id: '', courseId: 'c', maxCapacity: 1 }), TypeError);
});
