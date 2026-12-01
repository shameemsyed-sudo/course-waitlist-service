# course-waitlist-service

Enrollment, drop, and FIFO waitlist promotion for a **single course offering** with a fixed `maxCapacity`.
It is an in-memory Node.js library with no runtime or dev dependencies.
See [DESIGN.md](DESIGN.md) for contracts, invariants, policy, and concurrency.

## Starting point

No starter project, interfaces, or rubric documents were supplied; the workspace was empty. Following the
brief's fallback, this is a **minimal in-process service**. There is no frontend, HTTP server, database, or CLI.

## Assumptions

**Prerequisites**
- A learner is eligible if they exist in the learner directory **and** have completed every course ID in the
  offering's `prerequisiteCourseIds`. Only course IDs are checked: no grades or expiry.
- Eligibility is checked on every `enroll`, before capacity. An ineligible learner is rejected with
  `PREREQUISITES_NOT_MET` **even when the offering is full**. They never take a seat and are never waitlisted.

**Waitlist**
- Learners join the waitlist only when the offering is full (`enrolledCount == maxCapacity`).
  It is first in, first out: each new learner is added to the back.
- Each learner has at most one record: enrolled **or** waitlisted. A repeated `enroll` returns `ALREADY_ENROLLED`
  or `ALREADY_WAITLISTED`, and nothing changes.
- Only `drop` by an **enrolled** learner frees a seat and triggers promotion from the front of the queue.
  - `drop` by a waitlisted learner returns `NOT_ENROLLED`.
  - Leaving the queue uses `leaveWaitlist`, which frees no seat.
- **Ineligible learner at the front of the queue:** eligibility is checked again at the moment of promotion.
  - A learner who no longer meets the prerequisites, or no longer exists, is **skipped and removed** from the
    queue, and listed in the drop result's `skipped[]`.
  - The service then moves to the next learner, until it promotes someone eligible or the queue is empty.
    If the queue empties, the seat stays free.
- A learner who was skipped, dropped, or left the queue may enroll again. If the offering is full, they join at the back.

Full policy: [DESIGN.md §5](DESIGN.md#5-eligibility-and-ineligible-learner-policy).

## Prerequisites

- **Node.js 22 or later.** `npm test` passes a glob to `node --test`, which needs Node 21+.
  Developed and tested on Node 24.15.0.
- npm (bundled with Node).
- Git, only to clone the repository. Downloading the ZIP from GitHub also works.

**No other software or libraries need to be installed.**

## Built with

- JavaScript (ES modules) on Node.js. There are **no third-party packages**: `package.json` declares no
  `dependencies` or `devDependencies`.
- Only Node.js built-in modules are used:

  | Module | Used for |
  |---|---|
  | `node:test` | Test runner |
  | `node:assert/strict` | Test assertions |
  | `node:fs/promises`, `node:os`, `node:path`, `node:url` | Only in `scripts/mutation-test.js`, to build mutants in a temporary folder |

  The service code in `src/` imports nothing outside the project.

## Setup

```sh
git clone https://github.com/shameemsyed-sudo/course-waitlist-service.git
cd course-waitlist-service
npm install   # optional: there are no dependencies, so this downloads nothing
```

## Run

There is no server or CLI. The service is a library. To see it work end to end, run:

```sh
npm run demo
```

`examples/demo.js` walks through every main path, printing each result and the offering's state:
- enroll;
- prerequisite rejection;
- waitlisting;
- duplicate enroll;
- `leaveWaitlist`;
- drop with an ineligible head skipped and the next learner promoted;
- duplicate, not-enrolled, and unknown drops.

To use the library in your own code:

```js
import { CourseOffering, EnrollmentService, InMemoryLearnerDirectory } from './src/index.js';

const learners = new InMemoryLearnerDirectory().addLearner({ id: 'ana', completedCourseIds: ['CS101'] });
const service = new EnrollmentService({
  offering: new CourseOffering({ id: 'CS201-F26-01', courseId: 'CS201', maxCapacity: 30, prerequisiteCourseIds: ['CS101'] }),
  learnerDirectory: learners,
  lookupTimeoutMs: 2000, // optional; default 2000
});

const result = await service.enroll({ offeringId: 'CS201-F26-01', learnerId: 'ana' });
// → { ok: true, value: { outcome: 'ENROLLED', offeringId, learnerId: 'ana', enrolledCount: 1 } }
```

## Test

| Command | Runs |
|---|---|
| `npm test` | All suites in `test/` (78 tests) |
| `npm run test:requirements` | `test/requirements.test.js` only, with spec output. One `describe` block per requirement: enrollment, prerequisites, full capacity, FIFO promotion, ineligible head, invalid drops, concurrency. |
| `npm run test:mutations` | Mutation testing. Injects 8 known bugs, one at a time, into a temporary copy of `src/`, runs all tests against each, and fails if any bug goes uncaught. Takes about 30 s. |
| `node --test test/<file>.test.js` | A single file |

## Layout

```
src/
  index.js                           public exports
  EnrollmentService.js               enroll / drop / leaveWaitlist / getStatus / snapshot
  domain/CourseOffering.js           offering state, atomic commits, invariant checks
  domain/prerequisites.js            evaluatePrerequisites()
  domain/results.js                  ErrorCode, Outcome, LearnerStatus, SkipReason, ok()/fail()
  infra/AsyncMutex.js                FIFO lock
  infra/InMemoryLearnerDirectory.js  learner records (optional simulated latency)
examples/demo.js                     runnable walk-through
scripts/mutation-test.js             mutation-testing runner (npm run test:mutations)
test/                                node:test suites
```

## Known limitations and follow-up risks

1. **Single process only.** State lives in memory and is lost on restart. `AsyncMutex` only coordinates callers inside one process.
   Separate processes or `worker_threads` would each have their own state. Sharing state needs a database transaction or a distributed lock behind `runExclusive`.
2. **The lock can be held for a long time when the directory is slow.** During a drop, each waitlisted learner is looked up one at a time while the lock is held.
   In the worst case the lock is held for about `waitlist length × lookupTimeoutMs`.
3. **One failing lookup blocks drops.** If the lookup for any learner the promotion walk reaches fails, the whole drop is aborted with `DEPENDENCY_FAILURE`.
   That drop is blocked until the directory recovers. This is deliberate, to keep FIFO fair, but it reduces availability.
4. **Timed-out lookups are not cancelled.** The `getLearner` call keeps running in the background. Its result is discarded.
5. **`getStatus` does not resolve ID aliases.** It is synchronous and does no lookup, so `getStatus('Ana')` reports `NONE` while `ana` is enrolled.
   The mutating methods do resolve aliases.
6. **The directory contract is trusted.** `completedCourseIds` must be a `Set`. A directory returning an array makes the call **reject with a `TypeError`**
   instead of returning a result. State is unchanged and the lock is released (verified).
7. **Invariant checks run after mutation.** `assertInvariants()` runs at the end of each `commit*`. If it ever fired, it would throw after state had already changed, with no rollback.
   It is reachable only through a logic bug; each `commit*` validates its inputs before mutating.
8. **No history.** Only each learner's most recent exit is kept. Learners skipped during promotion go back to `NONE`, and are recorded only in that drop's `skipped[]` result.
9. **The prerequisite model is simple.** It checks only that course IDs are in the completed set: no grades, expiry, or co-requisites.
