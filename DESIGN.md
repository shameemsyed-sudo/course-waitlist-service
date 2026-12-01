# Design: course-waitlist-service

Enrollment, drop, and FIFO waitlist promotion for **one course offering** with a fixed capacity.
All statements below describe the code in `src/` and are exercised by the tests in `test/`.

## 1. Scope and Service boundary

**In scope:** for a single `CourseOffering`, the service can:
- enroll a learner, or put them on the waitlist;
- drop an enrolled learner and promote the next eligible one;
- let a learner leave the waitlist;
- check prerequisites against completed course IDs;
- report status and a snapshot.

**Out of scope:** frontend, database, course catalog, auth, payments, multi-term logic, and changing capacity at runtime.

| Module | Responsibility |
|---|---|
| `EnrollmentService` | The only entry point that changes state. Validates requests, resolves learner IDs, takes the lock, decides, and commits. |
| `CourseOffering` | Holds the offering's state. Synchronous reads and `commit*` methods; invariant checks. No I/O. |
| `evaluatePrerequisites` | Pure function: returns `{ eligible, missingCourseIds }`. |
| `AsyncMutex` | FIFO lock (`runExclusive(fn)`). |
| `LearnerDirectory` (interface) | `getLearner(id) → Promise<{ id, completedCourseIds: Set<string> } \| null>`. `InMemoryLearnerDirectory` is the bundled implementation. |

The directory is the one external dependency. The service holds no learner records of its own.

## 2. Data model

`CourseOffering` (configuration is frozen at construction):

| Field | Type | Notes |
|---|---|---|
| `id`, `courseId` | non-empty string | `offeringId` in requests must equal `id`, or the result is `UNKNOWN_OFFERING` |
| `maxCapacity` | positive integer | fixed |
| `prerequisiteCourseIds` | string[] | de-duplicated |
| `#enrolled` | `Set<string>` | in insertion order |
| `#waitlist` / `#waitlisted` | `string[]` + `Set<string>` | FIFO queue (head = index 0) plus a set for O(1) membership checks |
| `#exited` | `Map<string, 'DROPPED' \| 'LEFT_WAITLIST'>` | each learner's most recent exit; cleared when they enroll again |

A learner's status is derived from these fields: `NONE | ENROLLED | WAITLISTED | DROPPED | LEFT_WAITLIST`.
State is keyed by the directory's **canonical `learner.id`**, not by the raw request string (see §6).

## 3. API contract

All mutating methods are `async` and take `{ offeringId, learnerId }`. Each one **resolves** to a frozen object:
- `{ ok: true, value }`, or
- `{ ok: false, error: { code, message, details? } }`.

Domain errors never throw.

| Method | Success `value` | Error codes |
|---|---|---|
| `enroll` | `{ outcome: 'ENROLLED', enrolledCount }` or `{ outcome: 'WAITLISTED', waitlistPosition }` | `ALREADY_ENROLLED`, `ALREADY_WAITLISTED` (+ `waitlistPosition`), `PREREQUISITES_NOT_MET` (+ `missingCourseIds`) |
| `drop` | `{ outcome: 'DROPPED', promotedLearnerId \| null, skipped: [{ learnerId, reason, missingCourseIds? }], enrolledCount }` | `NOT_ENROLLED` (+ `currentStatus`), `ALREADY_DROPPED` |
| `leaveWaitlist` | `{ outcome: 'LEFT_WAITLIST', previousPosition, waitlistLength }` | `NOT_WAITLISTED` (+ `currentStatus`), `ALREADY_LEFT_WAITLIST` |
| `getStatus` (sync) | `{ status, waitlistPosition \| null }` | none beyond the common codes |
| `snapshot()` (sync) | `{ offeringId, courseId, maxCapacity, prerequisiteCourseIds, enrolledCount, enrolled[], waitlist[] }` | none |

- Every success `value` also includes `offeringId` and `learnerId`. In the mutating methods, `learnerId` is the canonical one.
- **Common error codes:**
  - `INVALID_REQUEST`: not an object, or `offeringId` / `learnerId` is missing, empty, or not a string.
  - `UNKNOWN_OFFERING`
  - `UNKNOWN_LEARNER`
  - `DEPENDENCY_FAILURE`: the directory threw, timed out, or returned a record without an `id`. `details.reason` is `ERROR` or `TIMEOUT`.
- **Errors never change state.** Each one is asserted against the full state snapshot in `test/requirements.test.js`, sections 2, 3 and 6.

## 4. Capacity and FIFO invariants

`CourseOffering.assertInvariants()` runs at the end of every `commit*`:

1. **I1:** `enrolled.size ≤ maxCapacity`
2. **I2:** a learner appears at most once, in at most one of {enrolled, waitlist}
3. **I3:** waitlist non-empty ⇒ `enrolled.size === maxCapacity` (no idle seat while someone waits)
4. **I4:** exited learners are in neither the enrolled set nor the waitlist

**FIFO rules:**
- New waitlist entries are appended to the tail.
- Promotion consumes entries from the head only.
- `leaveWaitlist` removes one entry and keeps the order of the rest.

`commitDrop` also rejects any promotion plan whose skipped and promoted IDs are not exactly the current head of the queue.

## 5. Eligibility and ineligible-learner policy

- **On enroll:** eligibility means the learner exists in the directory and has completed every course in `prerequisiteCourseIds`.
  - An ineligible learner gets `PREREQUISITES_NOT_MET` **whether or not the offering is full**. They never take a seat and never join the waitlist.
- **On drop (promotion):** the service walks the waitlist from the head and re-evaluates each learner **at that moment**.
  - A learner who no longer exists (`UNKNOWN_LEARNER`), or no longer meets the prerequisites (`PREREQUISITES_NOT_MET`), is **skipped and removed** from the queue. They are reported in `skipped[]`, and their status becomes `NONE`.
  - The first eligible learner is promoted, so capacity is full again.
  - If no one is eligible, the queue ends up empty and the seat stays free (this keeps I3 true).
- **After enrolling:** eligibility is checked only at enroll and at promotion. It is not checked again for a learner who already holds a seat. A learner who loses a prerequisite after enrolling **keeps their seat**, and only `drop` frees it.
- **Rejoining:** a learner who was skipped, dropped, or left may enroll again later. If the offering is full, they go to the back of the queue.

## 6. Concurrency mechanism

Node runs JavaScript on one thread, but each `await` on the learner directory lets another request run.
To keep requests from interfering, `enroll`, `drop` and `leaveWaitlist` each run inside one offering-wide FIFO `AsyncMutex`, in two phases:

1. **Read/plan (async, no mutation):**
   - resolve the learner's canonical ID;
   - check for duplicates;
   - look up the learner and evaluate prerequisites;
   - for `drop`, walk the waitlist to decide who is skipped and who is promoted.
2. **Commit (sync):** apply the decision with one `CourseOffering.commit*` call. Synchronous code cannot be interleaved, so the commit is atomic.

**What this guarantees:**
- If phase 1 fails (for example `DEPENDENCY_FAILURE`), the request returns and nothing changes. This includes a failure partway through the promotion walk.
- Because the lock is FIFO, requests take effect in the order they arrived.
- The lock is released in a `finally` block, so an exception inside a request does not deadlock later ones.
- `getStatus` and `snapshot` take no lock. Commits are synchronous, so a read never sees a half-applied change.

**Bounded lookups:** every `getLearner` call is raced against `lookupTimeoutMs` (default 2000 ms). A hung directory therefore cannot hold the lock forever.

**Canonical IDs:**
- If the requested ID already has a status in the offering, it is used directly, with no lookup. That keeps `drop` working after a learner's directory record is deleted.
- Otherwise the directory resolves the ID, and its `learner.id` becomes the key. So aliases (for example IDs that differ only in case) cannot take several seats.

**How it is tested:** `test/requirements.test.js` §7 and `test/concurrency.test.js`. They run seeded bursts of 300 interleaved calls and check:
- I1–I3 after every call completes;
- that the final counts match what the returned results add up to;
- a 20-way race for the last seat.

When I disabled the lock in a throwaway copy, these tests failed.

## 7. Key tradeoffs

| Decision | Chosen | Alternative rejected | Reason |
|---|---|---|---|
| Lock granularity | One lock per offering | Per-learner locks | Capacity and queue order are shared by all learners, so per-learner locks would allow overfilling. Each critical section is short. |
| Atomicity | Plan first, then one sync commit | Copy-on-write plus rollback | Nothing changes until the decision is final, so there is nothing to undo. |
| Error style | Result objects | Throwing exceptions | Callers handle every domain case explicitly. Throws are reserved for programming errors. |
| Duplicate requests | Explicit rejection (`ALREADY_*`) | Silent idempotent success | The caller learns the real state (for example their queue position) and no state changes. |
| Leaving the queue | Separate `leaveWaitlist` | Let `drop` also remove waitlisted learners | Only giving up a seat should free one and trigger promotion. `drop` on a waitlisted learner returns `NOT_ENROLLED`. |
| Ineligible at promotion | Skip and remove | Skip but keep in queue | Keeping them would re-check the same ineligible learners on every drop. They can rejoin at the back. |
| Lookup failure mid-promotion | Abort the whole drop | Promote past the failing learner | Skipping a learner only because of a lookup failure would break FIFO fairness. The drop can be retried. |
| Eligibility timing | Re-checked when promoted | Checked only when joining | Prerequisites can be revoked while a learner waits. The cost is one lookup per learner walked, under the lock. |
