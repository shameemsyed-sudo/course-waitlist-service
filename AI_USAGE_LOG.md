# Prompts

The prompts given to the AI coding assistant (Claude Code), verbatim and in order.

## Prompt 1: Implement the service

```text
Inspect the current workspace "course-waitlist-service" to see if any starter files, interfaces, or rubric documents exist. If not, Implement a bounded, single-course-offering enrollment, drop, and FIFO waitlist-promotion service in node.js following these strict scope rules:
1. Scope: Single course offering with fixed maxCapacity. Do NOT build a frontend, database, course catalog, auth, payments, or multi-term logic. Use clean in-memory persistence (or match the starter's data model if present).
2. Invariants & Policies:
    * A learner can only be enrolled once OR waitlisted once per offering (idempotent/clear rejection on duplicate requests without corrupting state).
    * Prerequisite rule: Enforce an explicit prerequisite check (e.g., required completed course IDs). Reject ineligible learners immediately on enroll rather than waitlisting them.
    * Waitlist & Promotion rule: When enrolledCount == maxCapacity, eligible learners join a FIFO waitlist. When an enrolled learner drops, free the seat and promote the earliest eligible learner in FIFO order. If a waitlisted learner is no longer eligible when reached, skip and remove them, continuing down the queue until an eligible learner is promoted or the queue is empty.
    * Invalid requests (unknown learner/offering, dropping a non-enrolled learner, duplicate drops) must return explicit, non-corrupting domain results/errors.
3. Concurrency: Protect state transitions (enroll, drop) against race conditions using thread-safe locking/transactions.
First propose the file structure and key interfaces, then implement the core service cleanly.
```

## Prompt 2: Review against failure modes

```text
Review my EnrollmentService implementation against these failure modes:
1. What happens if a learner who is already on the waitlist calls enroll a second time?
2. What happens if a waitlisted learner calls drop—does it cleanly remove them from the waitlist without falsely promoting someone else into a non-existent open seat?
3. What happens if 2 threads simultaneously call drop when 2 eligible learners are on the waitlist—are both promoted safely without exceeding maxCapacity?
Point out any subtle bugs or state-corruption risks in the current code without rewriting unrelated files.
```

## Prompt 3: Automated test suite

```text
Write a comprehensive, focused automated test suite covering:
1. Successful enrollment while capacity is available and prerequisites are met.
2. Prerequisite failure (rejected on enroll, does not consume capacity or enter waitlist).
3. Full capacity behavior (eligible learner enters waitlist; duplicate enroll requests from enrolled or waitlisted learners do not create duplicate records).
4. FIFO waitlist promotion on drop (earliest eligible learner is promoted; capacity remains full).
5. Ineligible learner at front of waitlist during promotion (skipped according to documented policy, next eligible learner promoted).
6. Invalid and duplicate drops (clear error/result returned, capacity and waitlist counts remain intact).
7. A focused concurrency test simulating simultaneous enroll and drop calls to verify enrolled.size() <= maxCapacity and zero duplicate enrollments.
Run the test suite and show the passing output
```

### Test results

Suite: `test/requirements.test.js`. Command: `npm run test:requirements`. Run on 2026-12-01 with Node v24.15.0.

```text
> course-waitlist-service@1.0.0 test:requirements
> node --test --test-reporter=spec test/requirements.test.js

▶ 1. Successful enrollment (seat available, prerequisites met)
  ✔ eligible learner is enrolled and occupies one seat (2.040375ms)
  ✔ learners fill the offering exactly up to maxCapacity, in request order (0.828834ms)
  ✔ a learner who meets every one of several prerequisites is enrolled (0.127416ms)
✔ 1. Successful enrollment (seat available, prerequisites met) (3.475834ms)
▶ 2. Prerequisite failure (rejected; no seat, no waitlist entry)
  ✔ ineligible learner is rejected while seats are free and consumes no capacity (0.219334ms)
  ✔ ineligible learner is rejected when full; they are NOT waitlisted (0.184667ms)
  ✔ partial prerequisites: only the missing course IDs are reported (0.238042ms)
  ✔ the seat an ineligible learner asked for is still available to the next eligible learner (0.188833ms)
  ✔ a rejection leaves no residue: the learner can enroll once they complete the prerequisite (0.156375ms)
✔ 2. Prerequisite failure (rejected; no seat, no waitlist entry) (1.242583ms)
▶ 3. Full capacity (waitlist; no duplicate records)
  ✔ eligible learner enters the FIFO waitlist when the offering is full (0.33425ms)
  ✔ duplicate enroll from an enrolled learner is rejected with no duplicate record (0.294333ms)
  ✔ duplicate enroll from a waitlisted learner is rejected; queue position kept (0.146459ms)
  ✔ repeated duplicate requests never change state (0.181916ms)
✔ 3. Full capacity (waitlist; no duplicate records) (1.064459ms)
▶ 4. FIFO waitlist promotion on drop
  ✔ drop promotes the earliest waitlisted learner and capacity stays full (0.3595ms)
  ✔ successive drops promote strictly in arrival order (0.208833ms)
  ✔ drop with an empty waitlist frees the seat; nobody is promoted (0.077167ms)
✔ 4. FIFO waitlist promotion on drop (0.693042ms)
▶ 5. Ineligible learner at the front of the waitlist during promotion
  ✔ ineligible head is skipped and removed; the next eligible learner is promoted (0.19525ms)
  ✔ several ineligible learners at the head are skipped in order (0.163083ms)
  ✔ if no waitlisted learner is eligible, the queue empties and the seat stays free (0.117042ms)
  ✔ eligibility is re-checked at promotion time, not at join time (0.117291ms)
✔ 5. Ineligible learner at the front of the waitlist during promotion (0.646167ms)
▶ 6. Invalid and duplicate drops (explicit result; counts intact)
  ✔ dropping a known learner who never enrolled → NOT_ENROLLED (0.135458ms)
  ✔ dropping a waitlisted learner → NOT_ENROLLED; no seat freed, no false promotion (0.092042ms)
  ✔ dropping an unknown learner → UNKNOWN_LEARNER (0.093166ms)
  ✔ duplicate drop → ALREADY_DROPPED; no second seat freed, no second promotion (0.533375ms)
  ✔ wrong offering and malformed requests → UNKNOWN_OFFERING / INVALID_REQUEST (0.486542ms)
✔ 6. Invalid and duplicate drops (explicit result; counts intact) (1.404042ms)
▶ 7. Concurrency: simultaneous enroll and drop calls
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1) (201.60125ms)
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 7) (269.253042ms)
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 42) (231.699083ms)
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1337) (234.124791ms)
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 2026) (259.803625ms)
  ✔ race for the last seat: 20 simultaneous enrolls, capacity 1 → exactly one seated, rest queued in order (49.033375ms)
  ✔ one learner spamming enroll while a seat-holder drops → exactly one record for that learner (7.525375ms)
✔ 7. Concurrency: simultaneous enroll and drop calls (1253.994791ms)
ℹ tests 31
ℹ suites 7
ℹ pass 31
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1334.257667
```

Full project suite, run the same day with `npm test`:

```text
ℹ tests 78
ℹ suites 7
ℹ pass 78
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1335.746083
```

### Do the tests catch real bugs? (1) Fault injection on the requirement suite

A suite that passes on its first run proves little on its own. To check it, I injected two faults at runtime through a
`node --import` preload file, without touching `src/`, and ran `test/requirements.test.js` against each.
Rerun on 2026-12-01 with Node v24.15.0:

| Fault injected | Result (31 tests) | Failing tests |
|---|---|---|
| **Lock disabled**: `AsyncMutex.runExclusive` calls the critical section without waiting | **6 failed**, 25 passed | all 5 seeded concurrency bursts, plus the race for the last seat. The other 25 tests send one request at a time, so it is expected that they pass. |
| **Capacity check disabled**: `isFull` always `false`, invariant checks turned off | **17 failed**, 14 passed | every waitlist, FIFO-promotion, ineligible-head, duplicate-from-waitlisted and duplicate-drop test, plus every concurrency test |

*Correction:* the session originally reported "14 failed" for the capacity fault. That figure came from output cut off
after 14 lines. The rerun with full output shows 17.

### Do the tests catch real bugs? (2) Mutation testing: `npm run test:mutations`

`scripts/mutation-test.js` works like this:
- It copies `src/` and `test/` to a temporary folder, then applies **one** source mutation (an exact text replacement).
- It runs the **whole** suite (78 tests) through `node:test`'s `run()` API. Per-test timeout is 5 s, so mutants that hang fail.
- A mutation is **killed** if at least one test fails. The script exits non-zero if any mutation survives.

Safeguards:
- An unmutated baseline must pass first.
- A mutation whose target text doesn't appear exactly once aborts the run, so a mutation that didn't apply can't be counted as caught or missed.
- The real `src/` is never changed. `npm test` still passes 78/78 afterwards.

M1–M6 cover the core rules, and M7–M8 undo the two review fixes. Run on 2026-12-01 with Node v24.15.0 (about 31 s).
A second run gave the same KILLED/SURVIVED result and the same failure counts for all eight.

```text
> course-waitlist-service@1.0.0 test:mutations
> node scripts/mutation-test.js

BASELINE  unmutated code  (0 failed | 78 passed (78))

KILLED    M1 no per-offering lock (callers do not wait for each other)  (11 failed | 67 passed (78))
   × concurrent enrolls never exceed capacity; overflow is waitlisted in request order
   × concurrent duplicate drops free exactly one seat and promote exactly one learner
   × mixed concurrent enrolls and drops preserve all invariants
   × AsyncMutex runs critical sections one at a time in FIFO order and releases on error
   × FM3: two concurrent drops with two eligible waitlisted learners promote both, in FIFO order, within capacity
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1)
   … and 5 more
KILLED    M2 drop() lets a waitlisted learner reach the promotion path  (9 failed | 69 passed (78))
   × mixed concurrent enrolls and drops preserve all invariants
   × dropping a waitlisted learner is NOT_ENROLLED and leaves the queue intact
   × FM2: drop by a waitlisted learner is rejected; no seat is freed and nobody is promoted
   × dropping a waitlisted learner → NOT_ENROLLED; no seat freed, no false promotion
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 7)
   … and 3 more
KILLED    M3 skip-and-RETAIN (ineligible learners stay queued)  (6 failed | 72 passed (78))
   × promotion skips and removes waitlisted learners who lost eligibility
   × if every waitlisted learner is ineligible, queue empties and seat stays free
   × a skipped learner may re-enroll once eligible again (goes to the back)
   × ineligible head is skipped and removed; the next eligible learner is promoted
   × several ineligible learners at the head are skipped in order
   × if no waitlisted learner is eligible, the queue empties and the seat stays free
KILLED    M4 seat released before awaiting lookups (no plan-then-commit)  (7 failed | 71 passed (78))
   × directory failure mid-promotion aborts the whole drop with no state change
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 7)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 42)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1337)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 2026)
   … and 1 more
KILLED    M5 no prerequisite re-check at promotion  (7 failed | 71 passed (78))
   × promotion skips and removes waitlisted learners who lost eligibility
   × if every waitlisted learner is ineligible, queue empties and seat stays free
   × a skipped learner may re-enroll once eligible again (goes to the back)
   × directory failure mid-promotion aborts the whole drop with no state change
   × ineligible head is skipped and removed; the next eligible learner is promoted
   × several ineligible learners at the head are skipped in order
   … and 1 more
KILLED    M6 no duplicate-waitlist check on enroll  (13 failed | 65 passed (78))
   × concurrent duplicate enrolls of the same learner produce exactly one entry
   × mixed concurrent enrolls and drops preserve all invariants
   × duplicate enroll of a waitlisted learner is rejected and keeps their position
   × FM1: a waitlisted learner who enrolls again is rejected; queue position and state unchanged
   × duplicate enroll from a waitlisted learner is rejected; queue position kept
   × repeated duplicate requests never change state
   … and 7 more
KILLED    M7 no lookup timeout (review fix 2 reverted)  (2 failed | 76 passed (78))
   × a hung lookup times out with DEPENDENCY_FAILURE and does not block later requests
   × a hung lookup during the promotion walk aborts the drop with no state change
KILLED    M8 raw request ID instead of canonical learner.id (review fix 1 reverted)  (3 failed | 75 passed (78))
   × aliases of one learner cannot take more than one seat
   × aliases cannot waitlist one learner twice; leaveWaitlist works through an alias
   × drop through an alias drops the canonical learner and promotes

8/8 mutations killed.
```

How to read these results:
- **M4 is caught two ways:**
  - The directory-failure test sees the seat freed with nobody promoted, after a drop that returned an error.
  - The concurrency bursts take a snapshot while another drop is partway through its waitlist walk, and see an empty
    seat with learners still waiting. `getStatus` and `snapshot` take no lock, so they are only safe because every
    change is applied in one synchronous step at the end.
- **Some failures are caught by `CourseOffering`'s own runtime checks, not just by test assertions.** For example,
  M2 trips the check in `commitDrop` that the learner is enrolled. The test still fails, so the bug still counts as caught.
- **M7 fails by timeout.** Without the lookup timeout, the hung-lookup tests never finish, and the 5 s per-test
  timeout fails them.

## Prompt 4: Design and README documentation

```text
Based strictly on the implemented code and passing tests, draft:
1. DESIGN.md: Service boundary, data models/API contracts, capacity & FIFO invariants, ineligible-learner policy, concurrency mechanism, and key tradeoffs.
2. README.md: Prerequisites, setup steps, exact commands to run the service and automated tests, and a concise list of known limitations or follow-up risks within scope.
Keep both documents concise, factual, and directly aligned with the code
```

## Follow-up prompts that changed the code

These two prompts were given between the main prompts above. Both led to code changes. They are recorded verbatim.

### Follow-up A: Add `leaveWaitlist` (given after Prompt 1)

```text
Add a leaveWaitlist method for waitlisted learners and record that exact decision in AI_USAGE_LOG.md, once done, let’s move on to next prompt
```

Result: `leaveWaitlist` was added, with 9 tests. See the dated `leaveWaitlist` entry in the AI Usage Log below.

### Follow-up B: Fault-injection results and mutation testing (given after Prompt 4)

Context:

  - **#1:** record the fault-injection checks already run on this project;
  - **#2:** build a real `npm run test:mutations` for this project.
- "HTTP smoke test" refers to the part of that screenshot with no equivalent here.

Result:
- `scripts/mutation-test.js` and `npm run test:mutations` were added. 8/8 mutations were killed.
- Both sets of results are recorded under Prompt 3.

---

# AI Usage Log

Design decisions made with an AI coding assistant (Claude Code) on this project: what the AI proposed,
what the human decided, and what changed as a result.

## Summary: what AI contributed and what I did

### What the AI (Claude Code) contributed

- **Implementation:** all of `src/`. It proposed the file structure and interfaces, then wrote:
  - `EnrollmentService` and `CourseOffering`;
  - the prerequisite rule;
  - the FIFO `AsyncMutex` lock;
  - `InMemoryLearnerDirectory`.

  After I asked for it, the AI also implemented `leaveWaitlist`.
- **Review (Prompt 2):**
  - It checked the three failure modes I named; all were already handled correctly.
  - It found and reproduced two bugs: one learner taking several seats through ID aliases, and a hung lookup
    freezing the offering.
  - It raised per-learner locks as a suggestion, and recommended rejecting it.
  - It implemented both fixes after I decided.
- **Its own mistakes, which it caught:**
  - With the new `LEFT_WAITLIST` status, `drop()` would have treated a learner who left the queue as enrolled.
  - It had reported 14 failing tests for an injected bug; the correct number was 17.
- **Tests:** every file in `test/` (78 tests), the fault-injection checks, and the mutation-testing runner
  (`scripts/mutation-test.js`).
- **Documentation and tooling:**
  - drafts of `DESIGN.md` and `README.md`;
  - the `examples/demo.js` walk-through;
  - raising the minimum Node version to 22, because `npm test` needs Node 21+;
  - the drafts of the entries in this log, including this summary.

### What I did

- **Set the scope and requirements** in the four main prompts and two follow-up prompts above:
  - the scope rules and policies;
  - the failure modes to check;
  - the seven test areas;
  - what the design and README documents must contain.
- **Made the decisions:**
  - **Adding `leaveWaitlist`:** my call. The AI had pointed out that a waitlisted learner had no way to leave
    the queue, but did not recommend either way.
  - **The review:** I accepted both bug fixes and rejected per-learner locks. In each case, my decision matched
    the AI's recommendation.
- **Asked for evidence the tests work:** fault injection and mutation testing, with the results recorded here.
- **Asked for a check against the assignment's expectations.** From the gaps it found, I chose which changes to
  make: this summary and an assumptions section in the README.
- **Edited the AI's output:** in `DESIGN.md`, I renamed section 1 from "Service boundary" to
  "Scope and Service boundary".
- **My own verification of the AI's work:**
  - Commands I ran on my machine, and their results (`npm test`, `npm run test:mutations`, `npm run demo`):

**Test 1: `npm test`**

```text
$ cd course-waitlist-service
$ npm test

> course-waitlist-service@1.0.0 test
> node --test "test/**/*.test.js"

✔ concurrent enrolls never exceed capacity; overflow is waitlisted in request order (154.204416ms)
✔ concurrent duplicate enrolls of the same learner produce exactly one entry (6.796167ms)
✔ concurrent duplicate drops free exactly one seat and promote exactly one learner (5.63325ms)
✔ mixed concurrent enrolls and drops preserve all invariants (110.296584ms)
✔ AsyncMutex runs critical sections one at a time in FIFO order and releases on error (6.685916ms)
✔ drop with an empty waitlist frees the seat (3.113375ms)
✔ drop promotes the waitlist head (FIFO) (0.754458ms)
✔ promotion skips and removes waitlisted learners who lost eligibility (0.588875ms)
✔ if every waitlisted learner is ineligible, queue empties and seat stays free (2.955292ms)
✔ a skipped learner may re-enroll once eligible again (goes to the back) (0.700125ms)
✔ dropping a waitlisted learner is NOT_ENROLLED and leaves the queue intact (0.202125ms)
✔ dropping a known but never-enrolled learner is NOT_ENROLLED (0.115ms)
✔ dropping an unknown learner is UNKNOWN_LEARNER (0.08425ms)
✔ duplicate drop is ALREADY_DROPPED and does not promote a second learner (0.229666ms)
✔ a dropped learner can re-enroll (0.203291ms)
✔ directory failure mid-promotion aborts the whole drop with no state change (0.449375ms)
✔ enrolls eligible learners while seats are free (1.452458ms)
✔ waitlists eligible learners in FIFO order once full (0.259167ms)
✔ rejects ineligible learner immediately when seats are free (0.1445ms)
✔ rejects ineligible learner instead of waitlisting when full (0.226916ms)
✔ duplicate enroll of an enrolled learner is rejected without changing state (0.230166ms)
✔ duplicate enroll of a waitlisted learner is rejected and keeps their position (1.422167ms)
✔ unknown learner and unknown offering are explicit errors (0.195959ms)
✔ malformed requests return INVALID_REQUEST (0.421042ms)
✔ directory failure during enroll returns DEPENDENCY_FAILURE and changes nothing (0.285166ms)
✔ getStatus reports each lifecycle state (0.46975ms)
✔ offering config is validated (0.267041ms)
✔ FM1: a waitlisted learner who enrolls again is rejected; queue position and state unchanged (1.863958ms)
✔ FM2: drop by a waitlisted learner is rejected; no seat is freed and nobody is promoted (0.385708ms)
✔ FM3: two concurrent drops with two eligible waitlisted learners promote both, in FIFO order, within capacity (700.108167ms)
✔ waitlisted learner leaves; learners behind move up; no seat change (1.718917ms)
✔ a learner who left is never promoted on a later drop (0.523666ms)
✔ duplicate leave is ALREADY_LEFT_WAITLIST and changes nothing (0.398542ms)
✔ enrolled learner cannot leaveWaitlist (must drop instead) (1.354416ms)
✔ dropped, never-joined, and unknown learners get explicit errors (0.30725ms)
✔ invalid request and unknown offering are rejected (0.109875ms)
✔ drop on a learner who left the waitlist is NOT_ENROLLED (does not reach promotion) (0.269292ms)
✔ a learner who left can re-join, at the back of the queue (0.207042ms)
✔ concurrent leave + drop: the leaver is never promoted, exactly one learner is promoted (9.024375ms)
▶ 1. Successful enrollment (seat available, prerequisites met)
  ✔ eligible learner is enrolled and occupies one seat (1.707542ms)
  ✔ learners fill the offering exactly up to maxCapacity, in request order (1.294333ms)
  ✔ a learner who meets every one of several prerequisites is enrolled (0.159459ms)
✔ 1. Successful enrollment (seat available, prerequisites met) (3.691708ms)
▶ 2. Prerequisite failure (rejected; no seat, no waitlist entry)
  ✔ ineligible learner is rejected while seats are free and consumes no capacity (0.240791ms)
  ✔ ineligible learner is rejected when full; they are NOT waitlisted (0.204167ms)
  ✔ partial prerequisites: only the missing course IDs are reported (0.14725ms)
  ✔ the seat an ineligible learner asked for is still available to the next eligible learner (0.169333ms)
  ✔ a rejection leaves no residue: the learner can enroll once they complete the prerequisite (0.156583ms)
✔ 2. Prerequisite failure (rejected; no seat, no waitlist entry) (1.072375ms)
▶ 3. Full capacity (waitlist; no duplicate records)
  ✔ eligible learner enters the FIFO waitlist when the offering is full (0.2605ms)
  ✔ duplicate enroll from an enrolled learner is rejected with no duplicate record (0.265292ms)
  ✔ duplicate enroll from a waitlisted learner is rejected; queue position kept (0.141417ms)
  ✔ repeated duplicate requests never change state (0.168375ms)
✔ 3. Full capacity (waitlist; no duplicate records) (0.927459ms)
▶ 4. FIFO waitlist promotion on drop
  ✔ drop promotes the earliest waitlisted learner and capacity stays full (0.369625ms)
  ✔ successive drops promote strictly in arrival order (0.212792ms)
  ✔ drop with an empty waitlist frees the seat; nobody is promoted (0.080375ms)
✔ 4. FIFO waitlist promotion on drop (0.715458ms)
▶ 5. Ineligible learner at the front of the waitlist during promotion
  ✔ ineligible head is skipped and removed; the next eligible learner is promoted (0.192333ms)
  ✔ several ineligible learners at the head are skipped in order (0.157208ms)
  ✔ if no waitlisted learner is eligible, the queue empties and the seat stays free (0.118458ms)
  ✔ eligibility is re-checked at promotion time, not at join time (0.110583ms)
✔ 5. Ineligible learner at the front of the waitlist during promotion (0.631125ms)
▶ 6. Invalid and duplicate drops (explicit result; counts intact)
  ✔ dropping a known learner who never enrolled → NOT_ENROLLED (0.138083ms)
  ✔ dropping a waitlisted learner → NOT_ENROLLED; no seat freed, no false promotion (0.095125ms)
  ✔ dropping an unknown learner → UNKNOWN_LEARNER (0.094625ms)
  ✔ duplicate drop → ALREADY_DROPPED; no second seat freed, no second promotion (0.528292ms)
  ✔ wrong offering and malformed requests → UNKNOWN_OFFERING / INVALID_REQUEST (0.125709ms)
✔ 6. Invalid and duplicate drops (explicit result; counts intact) (1.038958ms)
▶ 7. Concurrency: simultaneous enroll and drop calls
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1) (198.964958ms)
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 7) (264.188542ms)
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 42) (229.344125ms)
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1337) (217.506625ms)
  ✔ random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 2026) (249.826541ms)
  ✔ race for the last seat: 20 simultaneous enrolls, capacity 1 → exactly one seated, rest queued in order (45.790375ms)
  ✔ one learner spamming enroll while a seat-holder drops → exactly one record for that learner (8.693334ms)
✔ 7. Concurrency: simultaneous enroll and drop calls (1215.240625ms)
✔ aliases of one learner cannot take more than one seat (2.443125ms)
✔ aliases cannot waitlist one learner twice; leaveWaitlist works through an alias (0.448167ms)
✔ drop through an alias drops the canonical learner and promotes (0.497292ms)
✔ an enrolled learner whose directory record was deleted can still drop (0.185ms)
✔ a directory record without a valid id is a DEPENDENCY_FAILURE, not a corrupt entry (0.172333ms)
✔ a hung lookup times out with DEPENDENCY_FAILURE and does not block later requests (52.196292ms)
✔ a hung lookup during the promotion walk aborts the drop with no state change (51.777333ms)
✔ lookupTimeoutMs is validated (0.539917ms)
ℹ tests 78
ℹ suites 7
ℹ pass 78
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1317.57425
```

**Test 2: `npm run test:mutations`**

```text
$ npm run test:mutations

> course-waitlist-service@1.0.0 test:mutations
> node scripts/mutation-test.js

BASELINE  unmutated code  (0 failed | 78 passed (78))

KILLED    M1 no per-offering lock (callers do not wait for each other)  (11 failed | 67 passed (78))
   × concurrent enrolls never exceed capacity; overflow is waitlisted in request order
   × concurrent duplicate drops free exactly one seat and promote exactly one learner
   × mixed concurrent enrolls and drops preserve all invariants
   × AsyncMutex runs critical sections one at a time in FIFO order and releases on error
   × FM3: two concurrent drops with two eligible waitlisted learners promote both, in FIFO order, within capacity
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1)
   … and 5 more
KILLED    M2 drop() lets a waitlisted learner reach the promotion path  (9 failed | 69 passed (78))
   × mixed concurrent enrolls and drops preserve all invariants
   × dropping a waitlisted learner is NOT_ENROLLED and leaves the queue intact
   × FM2: drop by a waitlisted learner is rejected; no seat is freed and nobody is promoted
   × dropping a waitlisted learner → NOT_ENROLLED; no seat freed, no false promotion
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 7)
   … and 3 more
KILLED    M3 skip-and-RETAIN (ineligible learners stay queued)  (6 failed | 72 passed (78))
   × promotion skips and removes waitlisted learners who lost eligibility
   × if every waitlisted learner is ineligible, queue empties and seat stays free
   × a skipped learner may re-enroll once eligible again (goes to the back)
   × ineligible head is skipped and removed; the next eligible learner is promoted
   × several ineligible learners at the head are skipped in order
   × if no waitlisted learner is eligible, the queue empties and the seat stays free
KILLED    M4 seat released before awaiting lookups (no plan-then-commit)  (7 failed | 71 passed (78))
   × directory failure mid-promotion aborts the whole drop with no state change
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 7)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 42)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 1337)
   × random storm of 300 concurrent enroll/drop calls keeps enrolled.size <= maxCapacity (seed 2026)
   … and 1 more
KILLED    M5 no prerequisite re-check at promotion  (7 failed | 71 passed (78))
   × promotion skips and removes waitlisted learners who lost eligibility
   × if every waitlisted learner is ineligible, queue empties and seat stays free
   × a skipped learner may re-enroll once eligible again (goes to the back)
   × directory failure mid-promotion aborts the whole drop with no state change
   × ineligible head is skipped and removed; the next eligible learner is promoted
   × several ineligible learners at the head are skipped in order
   … and 1 more
KILLED    M6 no duplicate-waitlist check on enroll  (13 failed | 65 passed (78))
   × concurrent duplicate enrolls of the same learner produce exactly one entry
   × mixed concurrent enrolls and drops preserve all invariants
   × duplicate enroll of a waitlisted learner is rejected and keeps their position
   × FM1: a waitlisted learner who enrolls again is rejected; queue position and state unchanged
   × duplicate enroll from a waitlisted learner is rejected; queue position kept
   × repeated duplicate requests never change state
   … and 7 more
KILLED    M7 no lookup timeout (review fix 2 reverted)  (2 failed | 76 passed (78))
   × a hung lookup times out with DEPENDENCY_FAILURE and does not block later requests
   × a hung lookup during the promotion walk aborts the drop with no state change
KILLED    M8 raw request ID instead of canonical learner.id (review fix 1 reverted)  (3 failed | 75 passed (78))
   × aliases of one learner cannot take more than one seat
   × aliases cannot waitlist one learner twice; leaveWaitlist works through an alias
   × drop through an alias drops the canonical learner and promotes

8/8 mutations killed.
```

**Test 3: `npm run demo`**

```text
$ npm run demo

> course-waitlist-service@1.0.0 demo
> node examples/demo.js

enroll ana                     OK   {"outcome":"ENROLLED","offeringId":"CS201-F26-01","learnerId":"ana","enrolledCount":1}
enroll ben                     OK   {"outcome":"ENROLLED","offeringId":"CS201-F26-01","learnerId":"ben","enrolledCount":2}
enroll ivan (no CS101)         FAIL {"code":"PREREQUISITES_NOT_MET","message":"Learner ivan has not completed the required prerequisites.","details":{"offeringId":"CS201-F26-01","learnerId":"ivan","missingCourseIds":["CS101"]}}
enroll cal (full)              OK   {"outcome":"WAITLISTED","offeringId":"CS201-F26-01","learnerId":"cal","waitlistPosition":1}
enroll dee (full)              OK   {"outcome":"WAITLISTED","offeringId":"CS201-F26-01","learnerId":"dee","waitlistPosition":2}
enroll eve (full)              OK   {"outcome":"WAITLISTED","offeringId":"CS201-F26-01","learnerId":"eve","waitlistPosition":3}
enroll cal again (duplicate)   FAIL {"code":"ALREADY_WAITLISTED","message":"Learner cal is already waitlisted.","details":{"offeringId":"CS201-F26-01","learnerId":"cal","waitlistPosition":1}}
                               state: enrolled=["ana","ben"] waitlist=["cal","dee","eve"]
eve leaves waitlist            OK   {"outcome":"LEFT_WAITLIST","offeringId":"CS201-F26-01","learnerId":"eve","previousPosition":3,"waitlistLength":2}
drop ana (cal skipped)         OK   {"outcome":"DROPPED","offeringId":"CS201-F26-01","learnerId":"ana","promotedLearnerId":"dee","skipped":[{"learnerId":"cal","reason":"PREREQUISITES_NOT_MET","missingCourseIds":["CS101"]}],"enrolledCount":2}
                               state: enrolled=["ben","dee"] waitlist=[]
drop ana again (duplicate)     FAIL {"code":"ALREADY_DROPPED","message":"Learner ana has already dropped this offering.","details":{"offeringId":"CS201-F26-01","learnerId":"ana"}}
drop cal (not enrolled)        FAIL {"code":"NOT_ENROLLED","message":"Learner cal is not enrolled in this offering.","details":{"offeringId":"CS201-F26-01","learnerId":"cal","currentStatus":"NONE"}}
drop ghost (unknown)           FAIL {"code":"UNKNOWN_LEARNER","message":"Learner ghost does not exist.","details":{"learnerId":"ghost"}}
                               state: enrolled=["ben","dee"] waitlist=[]
```

- **Anything I questioned, changed, or rejected independently of the AI's recommendations:**
  - AI-Recommendation: "A small command-line script, so a reviewer can enter their own enroll and drop requests. This adds code, which goes against "prioritize over extra infrastructure""
  - Decision I made: Rejected

---

## 2026-12-01: Add `leaveWaitlist` for waitlisted learners

**Context.** In the initial implementation, `drop()` applied only to enrolled learners. Calling `drop()`
on a waitlisted learner returned `NOT_ENROLLED`. The AI flagged this as an open decision, because a
waitlisted learner had no way to leave the queue. The original scope did not ask for that feature.

**Decision (human).** Add a dedicated `leaveWaitlist` method for waitlisted learners.

**What was implemented (AI, reviewed by human).**
- `EnrollmentService.leaveWaitlist({ offeringId, learnerId })` is a separate method. It is not an
  overload of `drop()`. Leaving the queue and giving up a seat have different consequences, and
  only a drop frees a seat and triggers promotion.
- **Success:** returns `LEFT_WAITLIST` with `previousPosition` and the new `waitlistLength`. Learners
  behind the leaver move up one position. No seat is freed, so nothing is promoted. The invariant
  "waitlist non-empty ⇒ offering full" means a waitlisted learner never holds a seat.
- **Errors:** none of these change state.

  | Situation | Error |
  |---|---|
  | Learner already left the waitlist | `ALREADY_LEFT_WAITLIST` (mirrors `ALREADY_DROPPED`) |
  | Learner is enrolled, dropped, or never joined | `NOT_WAITLISTED` + `currentStatus`; enrolled learners must use `drop` |
  | Learner does not exist | `UNKNOWN_LEARNER` |
  | Malformed request / wrong offering | `INVALID_REQUEST` / `UNKNOWN_OFFERING` |
- **New status `LEFT_WAITLIST`.** The previous `dropped` set became a single "exited" map. Each learner
  maps to either `DROPPED` or `LEFT_WAITLIST`, so the two states cannot both apply to one learner.
  A learner who left may enroll again and goes to the back of the queue.
- **Concurrency:** the method runs under the same FIFO lock as `enroll` and `drop`, and its change is
  one synchronous commit (`CourseOffering.commitLeaveWaitlist`).
- **Bug the AI caught while making this change:** `drop()` assumed any status other than
  NONE, WAITLISTED or DROPPED meant ENROLLED. The new status would have reached the promotion path,
  where the invariant check would have thrown. Fixed in two ways:
  - `drop()` now returns `NOT_ENROLLED` for `LEFT_WAITLIST`.
  - `drop()` now has an explicit `status !== ENROLLED` guard before promotion.

**Verification.** 9 new tests are in `test/leave-waitlist.test.js`. Among other things, they check that:
- the learner who left is never promoted later;
- a duplicate leave changes nothing;
- the new `drop()` guard works;
- concurrent leave and drop requests promote exactly one learner.

Full suite: 36/36 passing.

---

## 2026-12-01: Failure-mode review of `EnrollmentService`

**What I asked for.** I asked the AI assistant (Claude Code) to review `EnrollmentService` against three
failure modes. I also asked it to flag any subtle bugs or state-corruption risks.

**Failure modes I checked. All three were already handled correctly.** Regression tests are in `test/failure-modes.test.js`.

| # | Scenario | Behaviour |
|---|---|---|
| 1 | Waitlisted learner calls `enroll` again | `ALREADY_WAITLISTED` with their current position; state unchanged |
| 2 | Waitlisted learner calls `drop` | `NOT_ENROLLED`. No seat is freed and nobody is promoted. Leaving the queue is `leaveWaitlist`'s job (see the entry above). |
| 3 | Two concurrent drops, two eligible learners waiting | Both drops are serialized by the offering lock. Each frees one seat and promotes one learner, in FIFO order, and capacity is never exceeded. Checked over repeated randomized runs. |

**Findings the AI reported, and my decisions.**

### Finding 1: one learner could take several seats through ID aliases. *Decision: accepted, fixed.*
The duplicate check used the raw request string. With a directory that resolves IDs case-insensitively,
as a database collation might, `ana`, `Ana` and `ANA` were each enrolled. That put one person in three seats.
I chose to key all offering state on the directory's canonical `learner.id`. An ID that already has a status
in the offering is used without a lookup. Without that fast path, an enrolled learner whose record was
deleted could not drop. I also chose to treat a directory record with no valid `id` as `DEPENDENCY_FAILURE`
instead of trusting it.

### Finding 2: a hung directory lookup froze the whole offering. *Decision: accepted, fixed.*
A `getLearner` call that never settles held the offering lock forever. Every later enroll, drop and
leaveWaitlist then queued behind it indefinitely, which the reproduction confirmed. I chose to bound every
lookup with `lookupTimeoutMs` (default 2000 ms, configurable in the constructor). A timeout returns
`DEPENDENCY_FAILURE` with `reason: 'TIMEOUT'` and changes no state. A timed-out lookup inside the promotion
walk aborts the whole drop, keeping it all-or-nothing.

### Suggestion 3: replace the offering-wide lock with per-learner locks. *Decision: rejected.*
The appeal was more parallelism. I rejected it for three reasons:
- **It would be unsafe.** The state that matters (enrolled count vs. `maxCapacity`, and waitlist order)
  is shared by every learner. Two different learners holding two different locks could both see the
  last free seat and both enroll, or both append to the waitlist out of arrival order.
- **Making it safe would add a second lock.** That brings lock-ordering and deadlock risk for no real
  gain, because each critical section is short and the bottleneck is directory latency, not the lock.
- **Fix 2 already removes the real throughput hazard,** which was a single hung lookup.

**Verification.** I reran the AI's reproduction scripts after the fixes:
- The alias case now seats `ana` once.
- The hung-lookup case now times out and the next request completes.

New tests are in `test/review-fixes.test.js`. Full suite: 47/47 passing.

**Known limitation, left as is.** `getStatus` is synchronous and takes no lock, so it does not resolve
aliases: `getStatus('Ana')` reports `NONE` while `ana` is enrolled. It is a read-only inconsistency, not
state corruption. Fixing it would mean making `getStatus` async, which changes the API.
