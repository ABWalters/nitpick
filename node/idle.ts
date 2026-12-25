// Counts the time since the server last had activity, against the longest limit that a command
// asked for. Without a limit, the server runs until it is stopped. Once the limit passes with no
// touch, onExpire runs once. Each touch only records the time; the timer re-arms itself when it
// fires, so a busy server does not reset a timer on every request.
const MAX_DELAY_MS = 2 ** 31 - 1; // the longest delay a Node timer accepts

export class IdleTimer {
  #limitMs: number | undefined;
  #lastActivity = Date.now();
  #timer: NodeJS.Timeout | undefined;
  #done = false;
  #expired = false;
  readonly #onExpire: () => void;

  constructor(onExpire: () => void) {
    this.#onExpire = onExpire;
  }

  get limitMs(): number | undefined {
    return this.#limitMs;
  }

  // True from the moment the limit passes. The server then refuses every command, while it closes.
  get expired(): boolean {
    return this.#expired;
  }

  touch(): void {
    this.#lastActivity = Date.now();
  }

  // Raises the limit to ms when none is set or ms is longer. A shorter ms changes nothing.
  // Returns the limit in force.
  raise(ms: number): number | undefined {
    if (!this.#done && (this.#limitMs === undefined || ms > this.#limitMs)) {
      this.#limitMs = ms;
      this.touch();
      this.#arm();
    }
    return this.#limitMs;
  }

  stop(): void {
    this.#done = true;
    clearTimeout(this.#timer);
  }

  #arm(): void {
    clearTimeout(this.#timer);
    if (this.#done || this.#limitMs === undefined) return;
    const remaining = this.#lastActivity + this.#limitMs - Date.now();
    if (remaining <= 0) {
      this.stop();
      this.#expired = true;
      this.#onExpire();
      return;
    }
    this.#timer = setTimeout(() => this.#arm(), Math.min(remaining, MAX_DELAY_MS));
    // The HTTP and agent servers keep the process alive; this timer must not keep it alive alone.
    this.#timer.unref();
  }
}
