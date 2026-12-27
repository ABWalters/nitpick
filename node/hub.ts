// Tells waiting `nitpick wait` commands that a session has a new round.
// Nothing is kept here: a waiter that is gone misses nothing, because unread rounds stay on disk.

export class Hub {
  readonly #listeners = new Map<string, Set<() => void>>();

  // Calls `fn` on each notify for this session. Returns a function that stops the calls.
  listen(id: string, fn: () => void): () => void {
    const set = this.#listeners.get(id) ?? new Set<() => void>();
    set.add(fn);
    this.#listeners.set(id, set);
    return () => {
      set.delete(fn);
      if (set.size === 0 && this.#listeners.get(id) === set) this.#listeners.delete(id);
    };
  }

  // True while a wait is blocked on this session.
  listening(id: string): boolean {
    return (this.#listeners.get(id)?.size ?? 0) > 0;
  }

  notify(id: string): void {
    for (const fn of [...(this.#listeners.get(id) ?? [])]) fn();
  }
}
