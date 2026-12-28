// Runs work one job at a time per key. Jobs for other keys do not wait for each other. A job that
// throws does not stop the jobs queued behind it.
export class KeyedLock {
  readonly #tails = new Map<string, Promise<void>>();

  run<T>(key: string, job: () => T | Promise<T>): Promise<T> {
    const earlier = this.#tails.get(key) ?? Promise.resolve();
    const result = earlier.then(job);
    const tail = result.then(
      () => {},
      () => {},
    );
    this.#tails.set(key, tail);
    void tail.then(() => {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    });
    return result;
  }

  // Resolves once every job queued so far has finished, for any key.
  async settled(): Promise<void> {
    while (this.#tails.size > 0) await Promise.all([...this.#tails.values()]);
  }
}
