/**
 * Slow work that admin requests start and shutdown has to wait for: a paid
 * model call or a database sweep must not outlive the store it writes to.
 */
export class InFlightWork {
  readonly #stopping = new AbortController();
  readonly #running = new Set<Promise<unknown>>();
  /** Aborted when the panel or its host stops; work joins it to its request's own signal. */
  readonly signal: AbortSignal;

  constructor(hostShutdown?: AbortSignal) {
    this.signal = AbortSignal.any([this.#stopping.signal, ...(hostShutdown === undefined ? [] : [hostShutdown])]);
  }

  /** Makes `stop` wait for `work`, and hands it back for the caller to await. */
  track<T>(work: Promise<T>): Promise<T> {
    this.#running.add(work);
    const forget = (): void => {
      this.#running.delete(work);
    };
    work.then(forget, forget);
    return work;
  }

  /** Aborts `signal` and resolves once everything tracked has settled, however it ended. */
  async stop(): Promise<void> {
    this.#stopping.abort(new Error('Admin server is stopping'));
    await Promise.allSettled(this.#running);
  }
}
