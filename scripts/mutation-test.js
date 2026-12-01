// Mutation testing: inject one known bug at a time into a throwaway copy of src/,
// run the whole test suite against it, and require at least one test to fail.
//
// Run: npm run test:mutations
//
// - The real src/ is never modified. Each mutant is built in a fresh temp directory.
// - Each mutation is an exact text replacement. If its target text does not
//   occur exactly once, the run aborts. A mutation that silently failed to apply
//   would otherwise be reported as SURVIVED (or as a false KILLED).
// - A baseline run of the unmutated copy must pass every test before any mutant runs.
// - Exit code: 0 if every mutant is killed, 1 otherwise.
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PER_TEST_TIMEOUT_MS = 5000; // mutants that hang (e.g. M7) fail by timeout
const MAX_LISTED_FAILURES = 6;

const SVC = 'src/EnrollmentService.js';
const OFFERING = 'src/domain/CourseOffering.js';
const MUTEX = 'src/infra/AsyncMutex.js';

/** @type {{ id: string, title: string, edits: { file: string, find: string, replace: string }[] }[]} */
const MUTATIONS = [
  {
    id: 'M1',
    title: 'no per-offering lock (callers do not wait for each other)',
    edits: [{
      file: MUTEX,
      find: '      await previous;\n      return await criticalSection();',
      replace: '      return await criticalSection();',
    }],
  },
  {
    id: 'M2',
    title: 'drop() lets a waitlisted learner reach the promotion path',
    edits: [
      {
        file: SVC,
        find: 'if (status === LearnerStatus.WAITLISTED || status === LearnerStatus.LEFT_WAITLIST) {',
        replace: 'if (status === LearnerStatus.LEFT_WAITLIST) {',
      },
      {
        file: SVC,
        find: 'if (status !== LearnerStatus.ENROLLED) {',
        replace: 'if (status !== LearnerStatus.ENROLLED && status !== LearnerStatus.WAITLISTED) {',
      },
    ],
  },
  {
    id: 'M3',
    title: 'skip-and-RETAIN (ineligible learners stay queued)',
    edits: [{
      file: OFFERING,
      find: 'const removed = this.#waitlist.splice(0, consumedFromHead.length);',
      replace: 'const removed = promotedLearnerId === null ? [] : this.#waitlist.splice(skippedLearnerIds.length, 1);',
    }],
  },
  {
    id: 'M4',
    title: 'seat released before awaiting lookups (no plan-then-commit)',
    edits: [
      {
        file: SVC,
        find: '      // ---- phase 1: plan the promotion by walking the waitlist in FIFO order ----',
        replace: '      offering.releaseSeatEarly(learnerId);\n      // ---- phase 1: plan the promotion by walking the waitlist in FIFO order ----',
      },
      {
        file: OFFERING,
        find: '  commitDrop({ learnerId, skippedLearnerIds, promotedLearnerId }) {\n    if (!this.#enrolled.has(learnerId)) {',
        replace: '  releaseSeatEarly(id) { this.#enrolled.delete(id); this.#exited.set(id, LearnerStatus.DROPPED); }\n\n'
          + '  commitDrop({ learnerId, skippedLearnerIds, promotedLearnerId }) {\n    if (false) {',
      },
    ],
  },
  {
    id: 'M5',
    title: 'no prerequisite re-check at promotion',
    edits: [{
      file: SVC,
      find: 'evaluatePrerequisites(candidate, offering.prerequisiteCourseIds)',
      replace: '({ eligible: true, missingCourseIds: [] })',
    }],
  },
  {
    id: 'M6',
    title: 'no duplicate-waitlist check on enroll',
    edits: [{
      file: SVC,
      find: '      if (status === LearnerStatus.WAITLISTED) {\n        return fail(ErrorCode.ALREADY_WAITLISTED',
      replace: '      if (false) {\n        return fail(ErrorCode.ALREADY_WAITLISTED',
    }],
  },
  {
    id: 'M7',
    title: 'no lookup timeout (review fix 2 reverted)',
    edits: [{
      file: SVC,
      find: 'timer = setTimeout(() => reject(new LookupTimeout(this.#lookupTimeoutMs)), this.#lookupTimeoutMs);',
      replace: 'timer = undefined;',
    }],
  },
  {
    id: 'M8',
    title: 'raw request ID instead of canonical learner.id (review fix 1 reverted)',
    edits: [{
      file: SVC,
      find: 'return ok({ learnerId: learner.id, learner });',
      replace: 'return ok({ learnerId: requestedId, learner });',
    }],
  },
];

async function makeCopy() {
  const dir = await mkdtemp(path.join(tmpdir(), 'cws-mutant-'));
  for (const entry of ['src', 'test', 'package.json']) {
    await cp(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
  }
  return dir;
}

async function applyEdits(dir, edits) {
  for (const { file, find, replace } of edits) {
    const target = path.join(dir, file);
    const source = await readFile(target, 'utf8');
    const occurrences = source.split(find).length - 1;
    if (occurrences !== 1) {
      throw new Error(`mutation target found ${occurrences}x (expected exactly 1) in ${file}:\n${find}`);
    }
    await writeFile(target, source.replace(find, replace));
  }
}

/** Runs every test file in `dir`; counts leaf tests only (describe blocks excluded). */
async function runSuite(dir) {
  const testDir = path.join(dir, 'test');
  const files = (await readdir(testDir)).filter((f) => f.endsWith('.test.js')).map((f) => path.join(testDir, f));
  let passed = 0;
  const failed = [];
  for await (const event of run({ files, timeout: PER_TEST_TIMEOUT_MS })) {
    if (event.data?.details?.type === 'suite') continue;
    if (event.type === 'test:pass') passed += 1;
    if (event.type === 'test:fail') failed.push(event.data.name);
  }
  return { passed, failed: [...new Set(failed)], failedCount: failed.length };
}

async function withCopy(edits, fn) {
  const dir = await makeCopy();
  try {
    await applyEdits(dir, edits);
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const summary = ({ passed, failedCount }) => `${failedCount} failed | ${passed} passed (${passed + failedCount})`;

const baseline = await withCopy([], runSuite);
if (baseline.failedCount > 0) {
  console.error(`BASELINE FAILED  (${summary(baseline)}). Fix the suite before mutation testing.`);
  for (const name of baseline.failed) console.error(`   × ${name}`);
  process.exit(1);
}
console.log(`BASELINE  unmutated code  (${summary(baseline)})\n`);

let killed = 0;
for (const mutation of MUTATIONS) {
  const result = await withCopy(mutation.edits, runSuite);
  const isKilled = result.failedCount > 0;
  if (isKilled) killed += 1;
  console.log(`${isKilled ? 'KILLED  ' : 'SURVIVED'}  ${mutation.id} ${mutation.title}  (${summary(result)})`);
  for (const name of result.failed.slice(0, MAX_LISTED_FAILURES)) console.log(`   × ${name}`);
  if (result.failed.length > MAX_LISTED_FAILURES) console.log(`   … and ${result.failed.length - MAX_LISTED_FAILURES} more`);
}

console.log(`\n${killed}/${MUTATIONS.length} mutations killed.`);
process.exit(killed === MUTATIONS.length ? 0 : 1);
