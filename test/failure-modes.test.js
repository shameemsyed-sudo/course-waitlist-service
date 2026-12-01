// Regression tests for the three failure modes raised in the EnrollmentService review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ErrorCode } from '../src/index.js';
import { setup } from './helpers.js';

const jitter = () => Math.floor(Math.random() * 5);

test('FM1: a waitlisted learner who enrolls again is rejected; queue position and state unchanged', async () => {
  const { enroll, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c'] });
  for (const id of ['a', 'b', 'c']) await enroll(id);
  const before = service.snapshot();
  const r = await enroll('b');
  assert.equal(r.error.code, ErrorCode.ALREADY_WAITLISTED);
  assert.equal(r.error.details.waitlistPosition, 1);
  assert.deepEqual(service.snapshot(), before);
});

test('FM2: drop by a waitlisted learner is rejected; no seat is freed and nobody is promoted', async () => {
  const { enroll, drop, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c'] });
  for (const id of ['a', 'b', 'c']) await enroll(id);
  const before = service.snapshot();
  const r = await drop('b');
  assert.equal(r.error.code, ErrorCode.NOT_ENROLLED);
  assert.deepEqual(service.snapshot(), before); // a still seated; b, c still queued in order
});

test('FM3: two concurrent drops with two eligible waitlisted learners promote both, in FIFO order, within capacity', async () => {
  for (let run = 0; run < 50; run += 1) {
    const { enroll, drop, service, offering } = setup({
      capacity: 2, eligible: ['a', 'b', 'w1', 'w2'], latencyMs: jitter,
    });
    for (const id of ['a', 'b', 'w1', 'w2']) await enroll(id);

    const [ra, rb] = await Promise.all([drop('a'), drop('b')]);

    assert.equal(ra.value.promotedLearnerId, 'w1');
    assert.equal(rb.value.promotedLearnerId, 'w2');
    const snap = service.snapshot();
    assert.deepEqual([...snap.enrolled].sort(), ['w1', 'w2']);
    assert.deepEqual(snap.waitlist, []);
    assert.ok(snap.enrolledCount <= snap.maxCapacity);
    offering.assertInvariants();
  }
});
