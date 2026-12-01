/**
 * In-memory learner records with each learner's completed course IDs.
 *
 * LearnerDirectory interface (the only method the service relies on):
 *   getLearner(learnerId: string): Promise<Learner | null>
 *
 * The lookup is async on purpose: real directories are I/O-bound, and the async
 * gap is what makes locking necessary. `latencyMs` adds an artificial delay
 * so tests can force requests to interleave.
 *
 * @typedef {import('../domain/prerequisites.js').Learner} Learner
 */
export class InMemoryLearnerDirectory {
  /** @type {Map<string, Set<string>>} */
  #learners = new Map();
  /** @type {(learnerId: string) => number} */
  #latency;

  /** @param {{ latencyMs?: number | ((learnerId: string) => number) }} [options] */
  constructor({ latencyMs = 0 } = {}) {
    this.#latency = typeof latencyMs === 'function' ? latencyMs : () => latencyMs;
  }

  /** @param {{ id: string, completedCourseIds?: string[] }} learner */
  addLearner({ id, completedCourseIds = [] }) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new TypeError('learner id must be a non-empty string');
    }
    this.#learners.set(id, new Set(completedCourseIds));
    return this;
  }

  removeLearner(id) {
    return this.#learners.delete(id);
  }

  recordCompletion(id, courseId) {
    this.#require(id).add(courseId);
  }

  /** e.g. a grade change that revokes a prerequisite */
  revokeCompletion(id, courseId) {
    this.#require(id).delete(courseId);
  }

  /** @returns {Promise<Learner | null>} a frozen snapshot, never a live reference */
  async getLearner(id) {
    const delay = this.#latency(id);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    const completed = this.#learners.get(id);
    if (!completed) return null;
    return Object.freeze({ id, completedCourseIds: new Set(completed) });
  }

  #require(id) {
    const completed = this.#learners.get(id);
    if (!completed) throw new Error(`unknown learner: ${id}`);
    return completed;
  }
}
