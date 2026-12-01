// Requirement-mapped acceptance suite for the single-offering enrollment service.
// Each `describe` block corresponds to one numbered requirement.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CourseOffering, EnrollmentService, ErrorCode, InMemoryLearnerDirectory,
  LearnerStatus, Outcome, SkipReason,
} from '../src/index.js';
import { OFFERING_ID, PREREQ, range, setup } from './helpers.js';

/** Enrolled / waitlist counts, for asserting that a rejected request changed nothing. */
const counts = (service) => {
  const s = service.snapshot();
  return { enrolled: s.enrolledCount, waitlist: s.waitlist.length };
};

/** Seeded PRNG (mulberry32), so a failing concurrency run can be replayed from its seed. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
describe('1. Successful enrollment (seat available, prerequisites met)', () => {
  test('eligible learner is enrolled and occupies one seat', async () => {
    const { enroll, service, status } = setup({ capacity: 3, eligible: ['ana'] });
    const r = await enroll('ana');

    assert.equal(r.ok, true);
    assert.equal(r.value.outcome, Outcome.ENROLLED);
    assert.equal(r.value.learnerId, 'ana');
    assert.equal(r.value.enrolledCount, 1);
    assert.equal(status('ana'), LearnerStatus.ENROLLED);
    assert.deepEqual(counts(service), { enrolled: 1, waitlist: 0 });
  });

  test('learners fill the offering exactly up to maxCapacity, in request order', async () => {
    const ids = range(4);
    const { enroll, service } = setup({ capacity: 4, eligible: ids });
    const seatCounts = [];
    for (const id of ids) seatCounts.push((await enroll(id)).value.enrolledCount);

    assert.deepEqual(seatCounts, [1, 2, 3, 4]);
    assert.deepEqual(service.snapshot().enrolled, ids);
    assert.deepEqual(service.snapshot().waitlist, []);
  });

  test('a learner who meets every one of several prerequisites is enrolled', async () => {
    const learners = new InMemoryLearnerDirectory().addLearner({ id: 'ana', completedCourseIds: ['CS101', 'MATH120', 'ENG100'] });
    const offering = new CourseOffering({ id: OFFERING_ID, courseId: 'CS201', maxCapacity: 2, prerequisiteCourseIds: ['CS101', 'MATH120'] });
    const service = new EnrollmentService({ offering, learnerDirectory: learners });

    const r = await service.enroll({ offeringId: OFFERING_ID, learnerId: 'ana' });
    assert.equal(r.value.outcome, Outcome.ENROLLED);
  });
});

// ---------------------------------------------------------------------------
describe('2. Prerequisite failure (rejected; no seat, no waitlist entry)', () => {
  test('ineligible learner is rejected while seats are free and consumes no capacity', async () => {
    const { enroll, service, status } = setup({ capacity: 2, ineligible: ['ivan'] });
    const r = await enroll('ivan');

    assert.equal(r.ok, false);
    assert.equal(r.error.code, ErrorCode.PREREQUISITES_NOT_MET);
    assert.deepEqual(r.error.details.missingCourseIds, [PREREQ]);
    assert.equal(status('ivan'), LearnerStatus.NONE);
    assert.deepEqual(counts(service), { enrolled: 0, waitlist: 0 });
  });

  test('ineligible learner is rejected when full; they are NOT waitlisted', async () => {
    const { enroll, service, status } = setup({ capacity: 1, eligible: ['ana'], ineligible: ['ivan'] });
    await enroll('ana');
    const r = await enroll('ivan');

    assert.equal(r.error.code, ErrorCode.PREREQUISITES_NOT_MET);
    assert.equal(status('ivan'), LearnerStatus.NONE);
    assert.deepEqual(counts(service), { enrolled: 1, waitlist: 0 });
  });

  test('partial prerequisites: only the missing course IDs are reported', async () => {
    const learners = new InMemoryLearnerDirectory().addLearner({ id: 'ivan', completedCourseIds: ['CS101'] });
    const offering = new CourseOffering({ id: OFFERING_ID, courseId: 'CS201', maxCapacity: 2, prerequisiteCourseIds: ['CS101', 'MATH120'] });
    const service = new EnrollmentService({ offering, learnerDirectory: learners });

    const r = await service.enroll({ offeringId: OFFERING_ID, learnerId: 'ivan' });
    assert.equal(r.error.code, ErrorCode.PREREQUISITES_NOT_MET);
    assert.deepEqual(r.error.details.missingCourseIds, ['MATH120']);
    assert.equal(service.snapshot().enrolledCount, 0);
  });

  test('the seat an ineligible learner asked for is still available to the next eligible learner', async () => {
    const { enroll, service } = setup({ capacity: 1, eligible: ['ana'], ineligible: ['ivan'] });
    await enroll('ivan');
    const r = await enroll('ana');

    assert.equal(r.value.outcome, Outcome.ENROLLED);
    assert.deepEqual(service.snapshot().enrolled, ['ana']);
  });

  test('a rejection leaves no residue: the learner can enroll once they complete the prerequisite', async () => {
    const { enroll, learners, status } = setup({ capacity: 1, ineligible: ['ivan'] });
    await enroll('ivan');
    learners.recordCompletion('ivan', PREREQ);

    assert.equal((await enroll('ivan')).value.outcome, Outcome.ENROLLED);
    assert.equal(status('ivan'), LearnerStatus.ENROLLED);
  });
});

// ---------------------------------------------------------------------------
describe('3. Full capacity (waitlist; no duplicate records)', () => {
  test('eligible learner enters the FIFO waitlist when the offering is full', async () => {
    const { enroll, service, status } = setup({ capacity: 2, eligible: ['a', 'b', 'w1', 'w2'] });
    await enroll('a');
    await enroll('b');
    const r1 = await enroll('w1');
    const r2 = await enroll('w2');

    assert.equal(r1.value.outcome, Outcome.WAITLISTED);
    assert.equal(r1.value.waitlistPosition, 1);
    assert.equal(r2.value.waitlistPosition, 2);
    assert.equal(status('w1'), LearnerStatus.WAITLISTED);
    assert.deepEqual(service.snapshot().waitlist, ['w1', 'w2']);
    assert.deepEqual(counts(service), { enrolled: 2, waitlist: 2 });
  });

  test('duplicate enroll from an enrolled learner is rejected with no duplicate record', async () => {
    const { enroll, service } = setup({ capacity: 2, eligible: ['a', 'b', 'w1'] });
    for (const id of ['a', 'b', 'w1']) await enroll(id);
    const before = service.snapshot();

    const r = await enroll('a');
    assert.equal(r.error.code, ErrorCode.ALREADY_ENROLLED);
    assert.deepEqual(service.snapshot(), before);
    assert.equal(service.snapshot().enrolled.filter((id) => id === 'a').length, 1);
    assert.ok(!service.snapshot().waitlist.includes('a'), 'enrolled learner must not also be waitlisted');
  });

  test('duplicate enroll from a waitlisted learner is rejected; queue position kept', async () => {
    const { enroll, service } = setup({ capacity: 1, eligible: ['a', 'w1', 'w2'] });
    for (const id of ['a', 'w1', 'w2']) await enroll(id);
    const before = service.snapshot();

    const r = await enroll('w1');
    assert.equal(r.error.code, ErrorCode.ALREADY_WAITLISTED);
    assert.equal(r.error.details.waitlistPosition, 1);
    assert.deepEqual(service.snapshot(), before);
  });

  test('repeated duplicate requests never change state', async () => {
    const { enroll, service } = setup({ capacity: 1, eligible: ['a', 'w1'] });
    await enroll('a');
    await enroll('w1');
    const before = service.snapshot();

    for (let i = 0; i < 5; i += 1) {
      assert.equal((await enroll('a')).error.code, ErrorCode.ALREADY_ENROLLED);
      assert.equal((await enroll('w1')).error.code, ErrorCode.ALREADY_WAITLISTED);
    }
    assert.deepEqual(service.snapshot(), before);
  });
});

// ---------------------------------------------------------------------------
describe('4. FIFO waitlist promotion on drop', () => {
  test('drop promotes the earliest waitlisted learner and capacity stays full', async () => {
    const { enroll, drop, service, status } = setup({ capacity: 2, eligible: ['a', 'b', 'w1', 'w2', 'w3'] });
    for (const id of ['a', 'b', 'w1', 'w2', 'w3']) await enroll(id);

    const r = await drop('a');
    assert.equal(r.value.outcome, Outcome.DROPPED);
    assert.equal(r.value.promotedLearnerId, 'w1');
    assert.deepEqual(r.value.skipped, []);
    assert.equal(r.value.enrolledCount, 2);
    assert.equal(status('a'), LearnerStatus.DROPPED);
    assert.equal(status('w1'), LearnerStatus.ENROLLED);
    assert.deepEqual(service.snapshot().waitlist, ['w2', 'w3']);
    assert.deepEqual(counts(service), { enrolled: 2, waitlist: 2 });
  });

  test('successive drops promote strictly in arrival order', async () => {
    const waiting = ['w1', 'w2', 'w3'];
    const { enroll, drop, service } = setup({ capacity: 3, eligible: ['a', 'b', 'c', ...waiting] });
    for (const id of ['a', 'b', 'c', ...waiting]) await enroll(id);

    const promoted = [];
    for (const id of ['b', 'c', 'a']) {
      promoted.push((await drop(id)).value.promotedLearnerId);
      assert.equal(service.snapshot().enrolledCount, 3, 'capacity stays full after each promotion');
    }
    assert.deepEqual(promoted, waiting);
    assert.deepEqual(service.snapshot().waitlist, []);
  });

  test('drop with an empty waitlist frees the seat; nobody is promoted', async () => {
    const { enroll, drop, service } = setup({ capacity: 2, eligible: ['a', 'b'] });
    await enroll('a');
    await enroll('b');

    const r = await drop('a');
    assert.equal(r.value.promotedLearnerId, null);
    assert.deepEqual(counts(service), { enrolled: 1, waitlist: 0 });
  });
});

// ---------------------------------------------------------------------------
describe('5. Ineligible learner at the front of the waitlist during promotion', () => {
  // Documented policy: on drop, the waitlist is walked from the head. A learner who
  // is no longer eligible is skipped AND removed. Promotion continues until an
  // eligible learner is promoted or the queue is empty.

  test('ineligible head is skipped and removed; the next eligible learner is promoted', async () => {
    const { enroll, drop, learners, service, status } = setup({ capacity: 1, eligible: ['a', 'w1', 'w2', 'w3'] });
    for (const id of ['a', 'w1', 'w2', 'w3']) await enroll(id);
    learners.revokeCompletion('w1', PREREQ);

    const r = await drop('a');
    assert.equal(r.value.promotedLearnerId, 'w2');
    assert.deepEqual(r.value.skipped, [
      { learnerId: 'w1', reason: SkipReason.PREREQUISITES_NOT_MET, missingCourseIds: [PREREQ] },
    ]);
    assert.equal(status('w1'), LearnerStatus.NONE, 'skipped learner is removed from the queue');
    assert.deepEqual(service.snapshot().enrolled, ['w2']);
    assert.deepEqual(service.snapshot().waitlist, ['w3']);
    assert.deepEqual(counts(service), { enrolled: 1, waitlist: 1 });
  });

  test('several ineligible learners at the head are skipped in order', async () => {
    const { enroll, drop, learners, service } = setup({ capacity: 1, eligible: ['a', 'w1', 'w2', 'w3', 'w4'] });
    for (const id of ['a', 'w1', 'w2', 'w3', 'w4']) await enroll(id);
    learners.revokeCompletion('w1', PREREQ);
    learners.removeLearner('w2'); // record deleted

    const r = await drop('a');
    assert.equal(r.value.promotedLearnerId, 'w3');
    assert.deepEqual(r.value.skipped.map((s) => [s.learnerId, s.reason]), [
      ['w1', SkipReason.PREREQUISITES_NOT_MET],
      ['w2', SkipReason.UNKNOWN_LEARNER],
    ]);
    assert.deepEqual(service.snapshot().waitlist, ['w4']);
  });

  test('if no waitlisted learner is eligible, the queue empties and the seat stays free', async () => {
    const { enroll, drop, learners, service } = setup({ capacity: 1, eligible: ['a', 'w1', 'w2'] });
    for (const id of ['a', 'w1', 'w2']) await enroll(id);
    learners.revokeCompletion('w1', PREREQ);
    learners.revokeCompletion('w2', PREREQ);

    const r = await drop('a');
    assert.equal(r.value.promotedLearnerId, null);
    assert.equal(r.value.skipped.length, 2);
    assert.deepEqual(counts(service), { enrolled: 0, waitlist: 0 });
  });

  test('eligibility is re-checked at promotion time, not at join time', async () => {
    const { enroll, drop, learners } = setup({ capacity: 1, eligible: ['a', 'w1', 'w2'] });
    for (const id of ['a', 'w1', 'w2']) await enroll(id);
    learners.revokeCompletion('w1', PREREQ);
    learners.recordCompletion('w1', PREREQ); // eligible again before the seat opens

    assert.equal((await drop('a')).value.promotedLearnerId, 'w1');
  });
});

// ---------------------------------------------------------------------------
describe('6. Invalid and duplicate drops (explicit result; counts intact)', () => {
  /** Full offering: 2 enrolled, 2 waitlisted, plus a known learner who never joined. */
  async function fullOffering() {
    const ctx = setup({ capacity: 2, eligible: ['a', 'b', 'w1', 'w2', 'idle'] });
    for (const id of ['a', 'b', 'w1', 'w2']) await ctx.enroll(id);
    return ctx;
  }

  test('dropping a known learner who never enrolled → NOT_ENROLLED', async () => {
    const { drop, service } = await fullOffering();
    const before = service.snapshot();
    const r = await drop('idle');
    assert.equal(r.error.code, ErrorCode.NOT_ENROLLED);
    assert.deepEqual(service.snapshot(), before);
  });

  test('dropping a waitlisted learner → NOT_ENROLLED; no seat freed, no false promotion', async () => {
    const { drop, service } = await fullOffering();
    const before = service.snapshot();
    const r = await drop('w1');
    assert.equal(r.error.code, ErrorCode.NOT_ENROLLED);
    assert.equal(r.error.details.currentStatus, LearnerStatus.WAITLISTED);
    assert.deepEqual(service.snapshot(), before);
  });

  test('dropping an unknown learner → UNKNOWN_LEARNER', async () => {
    const { drop, service } = await fullOffering();
    const before = service.snapshot();
    assert.equal((await drop('ghost')).error.code, ErrorCode.UNKNOWN_LEARNER);
    assert.deepEqual(service.snapshot(), before);
  });

  test('duplicate drop → ALREADY_DROPPED; no second seat freed, no second promotion', async () => {
    const { drop, service } = await fullOffering();
    assert.equal((await drop('a')).value.promotedLearnerId, 'w1');
    const afterFirst = service.snapshot();
    assert.deepEqual(counts(service), { enrolled: 2, waitlist: 1 });

    for (let i = 0; i < 3; i += 1) {
      assert.equal((await drop('a')).error.code, ErrorCode.ALREADY_DROPPED);
    }
    assert.deepEqual(service.snapshot(), afterFirst);
  });

  test('wrong offering and malformed requests → UNKNOWN_OFFERING / INVALID_REQUEST', async () => {
    const { service } = await fullOffering();
    const before = service.snapshot();
    assert.equal((await service.drop({ offeringId: 'MATH-999', learnerId: 'a' })).error.code, ErrorCode.UNKNOWN_OFFERING);
    for (const bad of [null, {}, { offeringId: OFFERING_ID }, { offeringId: OFFERING_ID, learnerId: '' }, { offeringId: OFFERING_ID, learnerId: 7 }]) {
      assert.equal((await service.drop(bad)).error.code, ErrorCode.INVALID_REQUEST, `for ${JSON.stringify(bad)}`);
    }
    assert.deepEqual(service.snapshot(), before);
  });
});

// ---------------------------------------------------------------------------
describe('7. Concurrency: simultaneous enroll and drop calls', () => {
  /**
   * Checks the safety properties against one snapshot:
   * no over-capacity, no duplicate seat, nobody both seated and queued,
   * no ineligible learner seated, and no idle seat while someone waits.
   */
  function assertSafe(snap, ineligible, label) {
    assert.ok(snap.enrolled.length <= snap.maxCapacity, `${label}: enrolled ${snap.enrolled.length} > max ${snap.maxCapacity}`);
    assert.equal(new Set(snap.enrolled).size, snap.enrolled.length, `${label}: duplicate enrollment`);
    assert.equal(new Set(snap.waitlist).size, snap.waitlist.length, `${label}: duplicate waitlist entry`);
    assert.ok(!snap.enrolled.some((id) => snap.waitlist.includes(id)), `${label}: learner both enrolled and waitlisted`);
    assert.ok(!snap.enrolled.some((id) => ineligible.includes(id)), `${label}: ineligible learner seated`);
    if (snap.waitlist.length > 0) assert.equal(snap.enrolled.length, snap.maxCapacity, `${label}: idle seat with a non-empty waitlist`);
  }

  for (const seed of [1, 7, 42, 1337, 2026]) {
    test(`random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed ${seed})`, async () => {
      const random = rng(seed);
      const eligible = range(25, 'E');
      const ineligible = range(5, 'X');
      const everyone = [...eligible, ...ineligible];
      const { enroll, drop, service } = setup({
        capacity: 6, eligible, ineligible, latencyMs: () => Math.floor(random() * 4),
      });

      // Fire every call before awaiting any, so they all interleave at their await points.
      const samples = [];
      const calls = Array.from({ length: 300 }, () => {
        const id = everyone[Math.floor(random() * everyone.length)]; // repeats: duplicate requests
        const op = random() < 0.6 ? enroll(id) : drop(id);
        // Sample the state the moment each call settles, mid-storm.
        return op.then((r) => { samples.push(service.snapshot()); return r; });
      });
      const results = await Promise.all(calls);

      samples.forEach((snap, i) => assertSafe(snap, ineligible, `seed ${seed}, sample ${i}`));
      const final = service.snapshot();
      assertSafe(final, ineligible, `seed ${seed}, final`);

      // Every call returned an explicit result (none threw).
      assert.ok(results.every((r) => typeof r.ok === 'boolean'));

      // Seat ledger: every seat change is accounted for by a returned result.
      const ok = results.filter((r) => r.ok).map((r) => r.value);
      const seated = ok.filter((v) => v.outcome === Outcome.ENROLLED).length;
      const promoted = ok.filter((v) => v.outcome === Outcome.DROPPED && v.promotedLearnerId).length;
      const dropped = ok.filter((v) => v.outcome === Outcome.DROPPED).length;
      assert.equal(final.enrolledCount, seated + promoted - dropped, `seed ${seed}: seat ledger mismatch`);

      // Waitlist ledger: joins minus promotions minus skips equals the final queue.
      const joined = ok.filter((v) => v.outcome === Outcome.WAITLISTED).length;
      const skipped = ok.filter((v) => v.outcome === Outcome.DROPPED).reduce((n, v) => n + v.skipped.length, 0);
      assert.equal(final.waitlist.length, joined - promoted - skipped, `seed ${seed}: waitlist ledger mismatch`);
    });
  }

  test('race for the last seat: 20 simultaneous enrolls, capacity 1 → exactly one seated, rest queued in order', async () => {
    const ids = range(20);
    const { enroll, service } = setup({ capacity: 1, eligible: ids, latencyMs: () => Math.floor(Math.random() * 5) });

    const results = await Promise.all(ids.map((id) => enroll(id)));
    assert.equal(results.filter((r) => r.value.outcome === Outcome.ENROLLED).length, 1);
    assert.deepEqual(service.snapshot().enrolled, ['L1']);
    assert.deepEqual(service.snapshot().waitlist, ids.slice(1));
  });

  test('one learner spamming enroll while a seat-holder drops → exactly one record for that learner', async () => {
    const { enroll, drop, service } = setup({ capacity: 1, eligible: ['a', 'spam'], latencyMs: () => Math.floor(Math.random() * 5) });
    await enroll('a');

    const calls = [];
    for (let i = 0; i < 10; i += 1) calls.push(enroll('spam'));
    calls.push(drop('a'));
    for (let i = 0; i < 10; i += 1) calls.push(enroll('spam'));
    const results = await Promise.all(calls);

    const snap = service.snapshot();
    const occurrences = [...snap.enrolled, ...snap.waitlist].filter((id) => id === 'spam').length;
    assert.equal(occurrences, 1);
    assert.deepEqual(snap.enrolled, ['spam']); // queued, then promoted when 'a' dropped
    assert.equal(results.filter((r) => r.ok && r.value.outcome !== Outcome.DROPPED).length, 1);
  });
});
