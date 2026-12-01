import { LearnerStatus } from './results.js';

/**
 * State of one course offering. All methods are synchronous and do no I/O:
 * a mutating call runs to completion without interleaving, so each commit is atomic.
 *
 * Only EnrollmentService should call the mutators, and only while it holds the
 * offering lock. Every mutator re-checks the invariants before it returns.
 *
 * Invariants:
 *   I1  enrolled.size <= maxCapacity
 *   I2  a learner is in at most one of {enrolled, waitlist}, and at most once
 *   I3  waitlist is non-empty  =>  enrolled.size === maxCapacity
 *   I4  exited ∩ (enrolled ∪ waitlist) = ∅   (exited = dropped or left the waitlist)
 */
export class CourseOffering {
  /** @type {Set<string>} insertion-ordered */
  #enrolled = new Set();
  /** @type {string[]} FIFO, index 0 = head */
  #waitlist = [];
  /** @type {Set<string>} mirror of #waitlist for O(1) membership */
  #waitlisted = new Set();
  /**
   * Learners whose most recent action was an exit: DROPPED (left a seat) or
   * LEFT_WAITLIST (left the queue). One map keeps the two states mutually exclusive.
   * @type {Map<string, string>}
   */
  #exited = new Map();

  /**
   * @param {{ id: string, courseId: string, maxCapacity: number, prerequisiteCourseIds?: string[] }} config
   */
  constructor({ id, courseId, maxCapacity, prerequisiteCourseIds = [] }) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new TypeError('offering id must be a non-empty string');
    }
    if (typeof courseId !== 'string' || courseId.length === 0) {
      throw new TypeError('courseId must be a non-empty string');
    }
    if (!Number.isInteger(maxCapacity) || maxCapacity < 1) {
      throw new RangeError('maxCapacity must be a positive integer');
    }
    if (!Array.isArray(prerequisiteCourseIds) || prerequisiteCourseIds.some((c) => typeof c !== 'string' || !c)) {
      throw new TypeError('prerequisiteCourseIds must be an array of non-empty strings');
    }
    this.id = id;
    this.courseId = courseId;
    this.maxCapacity = maxCapacity;
    this.prerequisiteCourseIds = Object.freeze([...new Set(prerequisiteCourseIds)]);
    Object.freeze(this);
  }

  // ---- reads -------------------------------------------------------------

  get enrolledCount() {
    return this.#enrolled.size;
  }

  get isFull() {
    return this.#enrolled.size >= this.maxCapacity;
  }

  /** @returns {string} one of LearnerStatus */
  statusOf(learnerId) {
    if (this.#enrolled.has(learnerId)) return LearnerStatus.ENROLLED;
    if (this.#waitlisted.has(learnerId)) return LearnerStatus.WAITLISTED;
    return this.#exited.get(learnerId) ?? LearnerStatus.NONE;
  }

  /** 1-based waitlist position, or null if not waitlisted. */
  waitlistPositionOf(learnerId) {
    if (!this.#waitlisted.has(learnerId)) return null;
    return this.#waitlist.indexOf(learnerId) + 1;
  }

  /** Copy of the waitlist in FIFO order. */
  waitlistIds() {
    return [...this.#waitlist];
  }

  snapshot() {
    return Object.freeze({
      offeringId: this.id,
      courseId: this.courseId,
      maxCapacity: this.maxCapacity,
      prerequisiteCourseIds: this.prerequisiteCourseIds,
      enrolledCount: this.#enrolled.size,
      enrolled: Object.freeze([...this.#enrolled]),
      waitlist: Object.freeze([...this.#waitlist]),
    });
  }

  // ---- atomic commits (called only by the service while it holds the lock) ----

  /** Seat the learner. Caller has verified status NONE/DROPPED and a free seat. */
  commitEnroll(learnerId) {
    this.#assertAbsent(learnerId);
    if (this.isFull) throw new Error('invariant: commitEnroll on a full offering');
    this.#exited.delete(learnerId);
    this.#enrolled.add(learnerId);
    this.assertInvariants();
  }

  /** Append the learner to the waitlist tail. Returns their 1-based position. */
  commitWaitlist(learnerId) {
    this.#assertAbsent(learnerId);
    if (!this.isFull) throw new Error('invariant: commitWaitlist while seats are free');
    this.#exited.delete(learnerId);
    this.#waitlist.push(learnerId);
    this.#waitlisted.add(learnerId);
    this.assertInvariants();
    return this.#waitlist.length;
  }

  /**
   * Drop an enrolled learner and apply a promotion plan computed earlier
   * under the same lock. `consumedFromHead` must equal the first N entries
   * of the waitlist: the skipped learners in order, then the promoted one if any.
   *
   * @param {{ learnerId: string, skippedLearnerIds: string[], promotedLearnerId: string | null }} plan
   */
  commitDrop({ learnerId, skippedLearnerIds, promotedLearnerId }) {
    if (!this.#enrolled.has(learnerId)) {
      throw new Error('invariant: commitDrop for a learner who is not enrolled');
    }
    const consumedFromHead = promotedLearnerId === null
      ? skippedLearnerIds
      : [...skippedLearnerIds, promotedLearnerId];
    consumedFromHead.forEach((id, i) => {
      if (this.#waitlist[i] !== id) {
        throw new Error('invariant: promotion plan does not match waitlist head (stale plan)');
      }
    });
    if (promotedLearnerId === null && skippedLearnerIds.length !== this.#waitlist.length) {
      throw new Error('invariant: no promotion, but eligible waitlist entries remain');
    }

    this.#enrolled.delete(learnerId);
    this.#exited.set(learnerId, LearnerStatus.DROPPED);

    const removed = this.#waitlist.splice(0, consumedFromHead.length);
    for (const id of removed) this.#waitlisted.delete(id);
    if (promotedLearnerId !== null) this.#enrolled.add(promotedLearnerId);

    this.assertInvariants();
  }

  /**
   * Remove a waitlisted learner from the queue. Learners behind them move up
   * one position. No seat is freed, so nothing is promoted. (By I3 the
   * offering is full whenever the waitlist is non-empty.)
   *
   * @returns {number} the 1-based position the learner held before leaving
   */
  commitLeaveWaitlist(learnerId) {
    if (!this.#waitlisted.has(learnerId)) {
      throw new Error('invariant: commitLeaveWaitlist for a learner who is not waitlisted');
    }
    const index = this.#waitlist.indexOf(learnerId);
    this.#waitlist.splice(index, 1);
    this.#waitlisted.delete(learnerId);
    this.#exited.set(learnerId, LearnerStatus.LEFT_WAITLIST);
    this.assertInvariants();
    return index + 1;
  }

  // ---- invariants --------------------------------------------------------

  assertInvariants() {
    if (this.#enrolled.size > this.maxCapacity) {
      throw new Error('invariant I1 violated: over capacity');
    }
    if (this.#waitlist.length !== this.#waitlisted.size) {
      throw new Error('invariant I2 violated: duplicate waitlist entry');
    }
    for (const id of this.#waitlist) {
      if (this.#enrolled.has(id)) throw new Error('invariant I2 violated: learner both enrolled and waitlisted');
      if (this.#exited.has(id)) throw new Error('invariant I4 violated');
    }
    for (const id of this.#enrolled) {
      if (this.#exited.has(id)) throw new Error('invariant I4 violated');
    }
    if (this.#waitlist.length > 0 && this.#enrolled.size !== this.maxCapacity) {
      throw new Error('invariant I3 violated: waitlist non-empty while seats are free');
    }
  }

  #assertAbsent(learnerId) {
    if (this.#enrolled.has(learnerId) || this.#waitlisted.has(learnerId)) {
      throw new Error('invariant I2 violated: learner already enrolled or waitlisted');
    }
  }
}
