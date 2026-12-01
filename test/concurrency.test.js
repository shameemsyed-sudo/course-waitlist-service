import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncMutex, ErrorCode, Outcome } from '../src/index.js';
import { PREREQ, range, setup } from './helpers.js';

// Random per-lookup latency forces awaits to interleave in arbitrary orders.
const jitter = () => Math.floor(Math.random() * 5);

test('concurrent enrolls never exceed capacity; overflow is waitlisted in request order', async () => {
  const ids = range(50);
  const { enroll, service } = setup({ capacity: 10, eligible: ids, latencyMs: jitter });

  const results = await Promise.all(ids.map((id) => enroll(id)));

  const enrolled = results.filter((r) => r.value.outcome === Outcome.ENROLLED);
  const waitlisted = results.filter((r) => r.value.outcome === Outcome.WAITLISTED);
  assert.equal(enrolled.length, 10);
  assert.equal(waitlisted.length, 40);
  const snap = service.snapshot();
  assert.deepEqual(snap.enrolled, ids.slice(0, 10));
  assert.deepEqual(snap.waitlist, ids.slice(10));
});

test('concurrent duplicate enrolls of the same learner produce exactly one entry', async () => {
  const { enroll, service } = setup({ capacity: 1, eligible: ['a', 'b'], latencyMs: jitter });
  await enroll('a');
  const results = await Promise.all(Array.from({ length: 20 }, () => enroll('b')));
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.ok(results.filter((r) => !r.ok).every((r) => r.error.code === ErrorCode.ALREADY_WAITLISTED));
  assert.deepEqual(service.snapshot().waitlist, ['b']);
});

test('concurrent duplicate drops free exactly one seat and promote exactly one learner', async () => {
  const { enroll, drop, service } = setup({ capacity: 1, eligible: ['a', 'b', 'c'], latencyMs: jitter });
  for (const id of ['a', 'b', 'c']) await enroll(id);

  const results = await Promise.all(Array.from({ length: 10 }, () => drop('a')));
  const succeeded = results.filter((r) => r.ok);
  assert.equal(succeeded.length, 1);
  assert.equal(succeeded[0].value.promotedLearnerId, 'b');
  assert.ok(results.filter((r) => !r.ok).every((r) => r.error.code === ErrorCode.ALREADY_DROPPED));
  assert.deepEqual(service.snapshot().enrolled, ['b']);
  assert.deepEqual(service.snapshot().waitlist, ['c']);
});

test('mixed concurrent enrolls and drops preserve all invariants', async () => {
  const ids = range(40);
  const { enroll, drop, learners, service, offering } = setup({ capacity: 5, eligible: ids, latencyMs: jitter });
  await Promise.all(ids.slice(0, 20).map((id) => enroll(id)));
  // Revoke eligibility for some queued learners so promotion has to skip them.
  for (const id of ['L7', 'L9', 'L12']) learners.revokeCompletion(id, PREREQ);

  const ops = [];
  for (let i = 0; i < 40; i += 1) {
    const id = ids[Math.floor(Math.random() * ids.length)];
    ops.push(Math.random() < 0.5 ? enroll(id) : drop(id));
  }
  const results = await Promise.all(ops);

  // Every call returned an explicit result, never a throw.
  assert.ok(results.every((r) => typeof r.ok === 'boolean'));
  offering.assertInvariants();
  const snap = service.snapshot();
  assert.ok(snap.enrolledCount <= 5);
  assert.equal(new Set([...snap.enrolled, ...snap.waitlist]).size, snap.enrolled.length + snap.waitlist.length);
  if (snap.waitlist.length > 0) assert.equal(snap.enrolledCount, 5);
});

test('AsyncMutex runs critical sections one at a time in FIFO order and releases on error', async () => {
  const mutex = new AsyncMutex();
  const order = [];
  let active = 0;
  const task = (n) => mutex.runExclusive(async () => {
    active += 1;
    assert.equal(active, 1);
    await new Promise((r) => setTimeout(r, jitter()));
    order.push(n);
    active -= 1;
    if (n === 2) throw new Error('boom');
  });
  const settled = await Promise.allSettled([1, 2, 3, 4].map(task));
  assert.deepEqual(order, [1, 2, 3, 4]);
  assert.equal(settled[1].status, 'rejected');
  assert.equal(mutex.pending, 0);
});
