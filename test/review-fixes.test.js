// Fixes adopted from the EnrollmentService review: canonical learner identity and lookup timeouts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CourseOffering, EnrollmentService, ErrorCode, Outcome } from '../src/index.js';

const O = 'CS201-F26-01';
const offering = (maxCapacity) => new CourseOffering({
  id: O, courseId: 'CS201', maxCapacity, prerequisiteCourseIds: ['CS101'],
});
const req = (learnerId) => ({ offeringId: O, learnerId });

/** Resolves IDs case-insensitively, the way a DB with a case-insensitive collation would. */
function caseInsensitiveDirectory(ids) {
  const records = new Map(ids.map((id) => [id, { id, completedCourseIds: new Set(['CS101']) }]));
  return { getLearner: async (id) => records.get(id.toLowerCase()) ?? null };
}

// ---- Fix 1: state is keyed by the directory's canonical learner.id ----

test('aliases of one learner cannot take more than one seat', async () => {
  const svc = new EnrollmentService({ offering: offering(3), learnerDirectory: caseInsensitiveDirectory(['ana']) });
  const results = [];
  for (const alias of ['ana', 'Ana', 'ANA']) results.push(await svc.enroll(req(alias)));
  assert.equal(results[0].value.outcome, Outcome.ENROLLED);
  assert.equal(results[1].error.code, ErrorCode.ALREADY_ENROLLED);
  assert.equal(results[2].error.code, ErrorCode.ALREADY_ENROLLED);
  assert.deepEqual(svc.snapshot().enrolled, ['ana']);
});

test('aliases cannot waitlist one learner twice; leaveWaitlist works through an alias', async () => {
  const svc = new EnrollmentService({ offering: offering(1), learnerDirectory: caseInsensitiveDirectory(['a', 'bo']) });
  await svc.enroll(req('a'));
  assert.equal((await svc.enroll(req('bo'))).value.outcome, Outcome.WAITLISTED);
  assert.equal((await svc.enroll(req('BO'))).error.code, ErrorCode.ALREADY_WAITLISTED);
  const left = await svc.leaveWaitlist(req('Bo'));
  assert.equal(left.value.learnerId, 'bo');
  assert.deepEqual(svc.snapshot().waitlist, []);
});

test('drop through an alias drops the canonical learner and promotes', async () => {
  const svc = new EnrollmentService({ offering: offering(1), learnerDirectory: caseInsensitiveDirectory(['ana', 'ben']) });
  await svc.enroll(req('ana'));
  await svc.enroll(req('ben'));
  const r = await svc.drop(req('ANA'));
  assert.equal(r.value.learnerId, 'ana');
  assert.equal(r.value.promotedLearnerId, 'ben');
  assert.equal((await svc.drop(req('Ana'))).error.code, ErrorCode.ALREADY_DROPPED);
});

test('an enrolled learner whose directory record was deleted can still drop', async () => {
  const records = new Map([['ana', { id: 'ana', completedCourseIds: new Set(['CS101']) }]]);
  const svc = new EnrollmentService({ offering: offering(1), learnerDirectory: { getLearner: async (id) => records.get(id) ?? null } });
  await svc.enroll(req('ana'));
  records.delete('ana');
  const r = await svc.drop(req('ana'));
  assert.equal(r.value.outcome, Outcome.DROPPED);
});

test('a directory record without a valid id is a DEPENDENCY_FAILURE, not a corrupt entry', async () => {
  const svc = new EnrollmentService({ offering: offering(1), learnerDirectory: { getLearner: async () => ({ completedCourseIds: new Set(['CS101']) }) } });
  const r = await svc.enroll(req('ana'));
  assert.equal(r.error.code, ErrorCode.DEPENDENCY_FAILURE);
  assert.equal(svc.snapshot().enrolledCount, 0);
});

// ---- Fix 2: directory lookups time out and the lock is always released ----

function hangingDirectory(hangingIds) {
  return {
    getLearner: async (id) => (hangingIds.has(id)
      ? new Promise(() => {})
      : { id, completedCourseIds: new Set(['CS101']) }),
  };
}

test('a hung lookup times out with DEPENDENCY_FAILURE and does not block later requests', async () => {
  const svc = new EnrollmentService({ offering: offering(3), learnerDirectory: hangingDirectory(new Set(['x'])), lookupTimeoutMs: 50 });
  const [rx, ry] = await Promise.all([svc.enroll(req('x')), svc.enroll(req('y'))]);
  assert.equal(rx.error.code, ErrorCode.DEPENDENCY_FAILURE);
  assert.equal(rx.error.details.reason, 'TIMEOUT');
  assert.equal(ry.value.outcome, Outcome.ENROLLED);
  assert.deepEqual(svc.snapshot().enrolled, ['y']);
});

test('a hung lookup during the promotion walk aborts the drop with no state change', async () => {
  const hanging = new Set();
  const svc = new EnrollmentService({ offering: offering(1), learnerDirectory: hangingDirectory(hanging), lookupTimeoutMs: 50 });
  for (const id of ['a', 'b', 'c']) await svc.enroll(req(id));
  hanging.add('b');
  const before = svc.snapshot();
  const r = await svc.drop(req('a'));
  assert.equal(r.error.code, ErrorCode.DEPENDENCY_FAILURE);
  assert.equal(r.error.details.reason, 'TIMEOUT');
  assert.deepEqual(svc.snapshot(), before);
  hanging.delete('b');
  assert.equal((await svc.drop(req('a'))).value.promotedLearnerId, 'b'); // recovers once the directory does
});

test('lookupTimeoutMs is validated', () => {
  const learnerDirectory = { getLearner: async () => null };
  for (const bad of [0, -1, NaN, Infinity]) {
    assert.throws(() => new EnrollmentService({ offering: offering(1), learnerDirectory, lookupTimeoutMs: bad }), RangeError);
  }
});
