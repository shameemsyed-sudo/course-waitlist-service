import { CourseOffering } from './domain/CourseOffering.js';
import { evaluatePrerequisites } from './domain/prerequisites.js';
import {
  ErrorCode, LearnerStatus, Outcome, SkipReason, fail, ok,
} from './domain/results.js';
import { AsyncMutex } from './infra/AsyncMutex.js';

/**
 * @typedef {import('./domain/results.js').Result} Result
 * @typedef {import('./domain/prerequisites.js').Learner} Learner
 * @typedef {{ getLearner(learnerId: string): Promise<Learner | null> }} LearnerDirectory
 * @typedef {{ offeringId: string, learnerId: string }} EnrollmentRequest
 */

/**
 * Enrollment, drop, and FIFO waitlist promotion for a single course offering.
 *
 * Concurrency / transaction model
 * -------------------------------
 * Every state-changing request runs inside one FIFO mutex and has two phases:
 *   1. Read/plan (async): look up learners, evaluate prerequisites, and decide
 *      the outcome. Nothing is mutated in this phase.
 *   2. Commit (sync): apply the decision with one synchronous CourseOffering
 *      call. Synchronous JS cannot be interleaved, so a commit is all or nothing.
 * If any dependency fails during phase 1, the request returns DEPENDENCY_FAILURE
 * and the offering is unchanged.
 *
 * Every directory lookup has a timeout (`lookupTimeoutMs`). A lookup that never
 * settles therefore cannot hold the lock forever and block all later requests.
 *
 * Learner identity
 * ----------------
 * State is keyed by the directory's canonical `learner.id`, not by the raw
 * request string. A directory may resolve aliases (e.g. case-insensitive IDs),
 * so keying on the raw string could seat one person once per alias.
 */
export const DEFAULT_LOOKUP_TIMEOUT_MS = 2000;

export class EnrollmentService {
  #offering;
  #learners;
  #lookupTimeoutMs;
  #lock = new AsyncMutex();

  /**
   * @param {{ offering: CourseOffering, learnerDirectory: LearnerDirectory, lookupTimeoutMs?: number }} deps
   */
  constructor({ offering, learnerDirectory, lookupTimeoutMs = DEFAULT_LOOKUP_TIMEOUT_MS }) {
    if (!(offering instanceof CourseOffering)) {
      throw new TypeError('offering must be a CourseOffering');
    }
    if (!learnerDirectory || typeof learnerDirectory.getLearner !== 'function') {
      throw new TypeError('learnerDirectory must implement getLearner(learnerId)');
    }
    if (!Number.isFinite(lookupTimeoutMs) || lookupTimeoutMs <= 0) {
      throw new RangeError('lookupTimeoutMs must be a positive number');
    }
    this.#offering = offering;
    this.#learners = learnerDirectory;
    this.#lookupTimeoutMs = lookupTimeoutMs;
  }

  /**
   * Enroll if a seat is free. If the offering is full, append to the FIFO waitlist.
   * Ineligible learners are rejected immediately and never waitlisted.
   *
   * @param {EnrollmentRequest} request
   * @returns {Promise<Result>}
   */
  async enroll(request) {
    const invalid = this.#validate(request);
    if (invalid) return invalid;
    const { offeringId } = request;

    return this.#lock.runExclusive(async () => {
      const offering = this.#offering;

      // ---- phase 1: read / plan ----
      const resolved = await this.#resolveLearner(request.learnerId);
      if (!resolved.ok) return resolved;
      const { learnerId } = resolved.value;

      // Duplicate guard, on the canonical ID: one enrollment OR one waitlist entry per learner.
      const status = offering.statusOf(learnerId);
      if (status === LearnerStatus.ENROLLED) {
        return fail(ErrorCode.ALREADY_ENROLLED, `Learner ${learnerId} is already enrolled.`, { offeringId, learnerId });
      }
      if (status === LearnerStatus.WAITLISTED) {
        return fail(ErrorCode.ALREADY_WAITLISTED, `Learner ${learnerId} is already waitlisted.`, {
          offeringId, learnerId, waitlistPosition: offering.waitlistPositionOf(learnerId),
        });
      }

      // Re-enrolling after an exit takes the fast path, which skips the lookup.
      // Fetch the record now to check eligibility.
      let { learner } = resolved.value;
      if (!learner) {
        const lookup = await this.#lookupLearner(learnerId);
        if (!lookup.ok) return lookup;
        learner = lookup.value.learner;
        if (!learner) {
          return fail(ErrorCode.UNKNOWN_LEARNER, `Learner ${learnerId} does not exist.`, { learnerId });
        }
      }
      const decision = evaluatePrerequisites(learner, offering.prerequisiteCourseIds);
      if (!decision.eligible) {
        return fail(ErrorCode.PREREQUISITES_NOT_MET, `Learner ${learnerId} has not completed the required prerequisites.`, {
          offeringId, learnerId, missingCourseIds: decision.missingCourseIds,
        });
      }

      // ---- phase 2: commit (synchronous, atomic) ----
      if (!offering.isFull) {
        offering.commitEnroll(learnerId);
        return ok({ outcome: Outcome.ENROLLED, offeringId, learnerId, enrolledCount: offering.enrolledCount });
      }
      const waitlistPosition = offering.commitWaitlist(learnerId);
      return ok({ outcome: Outcome.WAITLISTED, offeringId, learnerId, waitlistPosition });
    });
  }

  /**
   * Drop an enrolled learner and promote the earliest eligible waitlisted learner.
   * Waitlisted learners who are no longer eligible when reached (prerequisite
   * revoked, or record deleted) are skipped and removed from the queue.
   *
   * @param {EnrollmentRequest} request
   * @returns {Promise<Result>}
   */
  async drop(request) {
    const invalid = this.#validate(request);
    if (invalid) return invalid;
    const { offeringId } = request;

    return this.#lock.runExclusive(async () => {
      const offering = this.#offering;
      const resolved = await this.#resolveLearner(request.learnerId);
      if (!resolved.ok) return resolved;
      const { learnerId } = resolved.value;
      const status = offering.statusOf(learnerId);

      if (status === LearnerStatus.DROPPED) {
        return fail(ErrorCode.ALREADY_DROPPED, `Learner ${learnerId} has already dropped this offering.`, { offeringId, learnerId });
      }
      if (status === LearnerStatus.WAITLISTED || status === LearnerStatus.LEFT_WAITLIST) {
        return fail(ErrorCode.NOT_ENROLLED, `Learner ${learnerId} is not enrolled; there is no seat to drop.`, {
          offeringId, learnerId, currentStatus: status,
        });
      }
      if (status !== LearnerStatus.ENROLLED) {
        // A known learner who never joined (NONE). This also guards against any
        // future status reaching the promotion path.
        return fail(ErrorCode.NOT_ENROLLED, `Learner ${learnerId} is not enrolled in this offering.`, {
          offeringId, learnerId, currentStatus: status,
        });
      }

      // ---- phase 1: plan the promotion by walking the waitlist in FIFO order ----
      const skipped = [];
      let promotedLearnerId = null;
      for (const candidateId of offering.waitlistIds()) {
        const lookup = await this.#lookupLearner(candidateId);
        if (!lookup.ok) return lookup; // abort: nothing has been mutated
        const candidate = lookup.value.learner;
        if (!candidate) {
          skipped.push({ learnerId: candidateId, reason: SkipReason.UNKNOWN_LEARNER });
          continue;
        }
        const decision = evaluatePrerequisites(candidate, offering.prerequisiteCourseIds);
        if (!decision.eligible) {
          skipped.push({
            learnerId: candidateId,
            reason: SkipReason.PREREQUISITES_NOT_MET,
            missingCourseIds: decision.missingCourseIds,
          });
          continue;
        }
        promotedLearnerId = candidateId;
        break;
      }

      // ---- phase 2: commit (synchronous, atomic) ----
      offering.commitDrop({
        learnerId,
        skippedLearnerIds: skipped.map((s) => s.learnerId),
        promotedLearnerId,
      });

      return ok({
        outcome: Outcome.DROPPED,
        offeringId,
        learnerId,
        promotedLearnerId,
        skipped: Object.freeze(skipped.map((s) => Object.freeze(s))),
        enrolledCount: offering.enrolledCount,
      });
    });
  }

  /**
   * A waitlisted learner removes themselves from the queue. Learners behind them
   * move up one position. No seat is freed, so nothing is promoted.
   * Enrolled learners must use drop() instead.
   *
   * @param {EnrollmentRequest} request
   * @returns {Promise<Result>}
   */
  async leaveWaitlist(request) {
    const invalid = this.#validate(request);
    if (invalid) return invalid;
    const { offeringId } = request;

    return this.#lock.runExclusive(async () => {
      const offering = this.#offering;
      const resolved = await this.#resolveLearner(request.learnerId);
      if (!resolved.ok) return resolved;
      const { learnerId } = resolved.value;
      const status = offering.statusOf(learnerId);

      if (status === LearnerStatus.LEFT_WAITLIST) {
        return fail(ErrorCode.ALREADY_LEFT_WAITLIST, `Learner ${learnerId} has already left the waitlist.`, { offeringId, learnerId });
      }
      if (status !== LearnerStatus.WAITLISTED) {
        return fail(ErrorCode.NOT_WAITLISTED, `Learner ${learnerId} is not on the waitlist.`, {
          offeringId, learnerId, currentStatus: status,
        });
      }

      // ---- commit (synchronous, atomic); no reads needed ----
      const previousPosition = offering.commitLeaveWaitlist(learnerId);
      return ok({
        outcome: Outcome.LEFT_WAITLIST,
        offeringId,
        learnerId,
        previousPosition,
        waitlistLength: offering.waitlistIds().length,
      });
    });
  }

  /**
   * Read-only status lookup. Commits are synchronous, so a read never sees
   * a half-applied state and needs no lock.
   *
   * @param {EnrollmentRequest} request
   * @returns {Result}
   */
  getStatus(request) {
    const invalid = this.#validate(request);
    if (invalid) return invalid;
    const { offeringId, learnerId } = request;
    return ok({
      offeringId,
      learnerId,
      status: this.#offering.statusOf(learnerId),
      waitlistPosition: this.#offering.waitlistPositionOf(learnerId),
    });
  }

  /** Immutable point-in-time view of the offering. */
  snapshot() {
    return this.#offering.snapshot();
  }

  // ---- helpers -----------------------------------------------------------

  /** @returns {Result | null} */
  #validate(request) {
    if (request === null || typeof request !== 'object') {
      return fail(ErrorCode.INVALID_REQUEST, 'Request must be an object with offeringId and learnerId.');
    }
    const { offeringId, learnerId } = request;
    if (typeof offeringId !== 'string' || offeringId.trim() === '') {
      return fail(ErrorCode.INVALID_REQUEST, 'offeringId must be a non-empty string.', { field: 'offeringId' });
    }
    if (typeof learnerId !== 'string' || learnerId.trim() === '') {
      return fail(ErrorCode.INVALID_REQUEST, 'learnerId must be a non-empty string.', { field: 'learnerId' });
    }
    if (offeringId !== this.#offering.id) {
      return fail(ErrorCode.UNKNOWN_OFFERING, `Offering ${offeringId} does not exist.`, { offeringId });
    }
    return null;
  }

  /**
   * Maps a requested learner ID to the canonical ID that keys offering state.
   *
   * Fast path: an ID that already has a status in the offering is canonical,
   * because state is only ever written under canonical IDs. No lookup happens,
   * so an enrolled learner whose directory record was deleted can still drop.
   *
   * Otherwise the directory resolves the ID, and its `learner.id` is used.
   * An alias such as "Ana" for "ana" then lands on the same state entry.
   *
   * @returns {Promise<Result>} ok({ learnerId, learner? }) | UNKNOWN_LEARNER | DEPENDENCY_FAILURE
   */
  async #resolveLearner(requestedId) {
    if (this.#offering.statusOf(requestedId) !== LearnerStatus.NONE) {
      return ok({ learnerId: requestedId, learner: null });
    }
    const lookup = await this.#lookupLearner(requestedId);
    if (!lookup.ok) return lookup;
    const { learner } = lookup.value;
    if (!learner) {
      return fail(ErrorCode.UNKNOWN_LEARNER, `Learner ${requestedId} does not exist.`, { learnerId: requestedId });
    }
    return ok({ learnerId: learner.id, learner });
  }

  /**
   * Directory lookup with a timeout. A throw, a rejection, a timeout, or a
   * malformed record each becomes a DEPENDENCY_FAILURE result, never an exception.
   * After a timeout, the late lookup's result is ignored.
   */
  async #lookupLearner(learnerId) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new LookupTimeout(this.#lookupTimeoutMs)), this.#lookupTimeoutMs);
    });
    try {
      const learner = await Promise.race([
        Promise.resolve().then(() => this.#learners.getLearner(learnerId)),
        timeout,
      ]);
      if (learner && (typeof learner.id !== 'string' || learner.id.length === 0)) {
        return fail(ErrorCode.DEPENDENCY_FAILURE, 'Learner directory returned a record without a valid id; no state was changed.', { learnerId });
      }
      return ok({ learner: learner ?? null });
    } catch (cause) {
      return fail(ErrorCode.DEPENDENCY_FAILURE, 'Learner directory lookup failed; no state was changed.', {
        learnerId,
        reason: cause instanceof LookupTimeout ? 'TIMEOUT' : 'ERROR',
        cause: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      clearTimeout(timer);
    }
  }
}

class LookupTimeout extends Error {
  constructor(ms) {
    super(`learner lookup timed out after ${ms}ms`);
    this.name = 'LookupTimeout';
  }
}
