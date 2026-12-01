/**
 * FIFO async mutex.
 *
 * Node runs JavaScript on one thread, but an async operation gives up control at
 * every `await`. Two enroll requests could both read "1 seat left" before either
 * commits. This lock runs critical sections one at a time, in the order they were
 * requested, so the read → decide → commit sequence of each request is isolated.
 *
 * (For multi-process or worker_threads deployments, replace this with a
 * shared lock or a DB transaction. The service only depends on `runExclusive`.)
 */
export class AsyncMutex {
  /** @type {Promise<void>} */
  #tail = Promise.resolve();
  #pending = 0;

  /**
   * @template T
   * @param {() => Promise<T> | T} criticalSection
   * @returns {Promise<T>}
   */
  async runExclusive(criticalSection) {
    const previous = this.#tail;
    /** @type {() => void} */
    let release;
    this.#tail = new Promise((resolve) => { release = resolve; });
    this.#pending += 1;
    try {
      await previous;
      return await criticalSection();
    } finally {
      this.#pending -= 1;
      release();
    }
  }

  /** Number of callers holding or waiting for the lock (for diagnostics/tests). */
  get pending() {
    return this.#pending;
  }
}
