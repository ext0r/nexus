// shortcut: guard state lives in process memory and resets on restart; move it to Redis if the API ever runs as more than one instance.
const MAX_TRACKED_KEYS = 5000;

interface FailureState {
  count: number;
  windowStart: number;
  lockedUntil: number;
}

/**
 * Per-account brute-force guard. IP rate limits alone let an attacker spread guesses across
 * addresses; this locks the account itself after repeated failures inside a window.
 */
export class LoginGuard {
  private readonly failures = new Map<string, FailureState>();

  constructor(
    private readonly maxFailures = 5,
    private readonly windowMs = 15 * 60_000,
    private readonly lockMs = 15 * 60_000,
    private readonly now: () => number = Date.now
  ) {}

  /** Seconds until the key may try again, or 0 when it is not locked. */
  retryAfterSeconds(key: string): number {
    const state = this.failures.get(key);
    if (!state) return 0;
    const remaining = state.lockedUntil - this.now();
    return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
  }

  recordFailure(key: string): void {
    const now = this.now();
    let state = this.failures.get(key);
    if (!state || now - state.windowStart > this.windowMs) {
      state = { count: 0, windowStart: now, lockedUntil: 0 };
    }
    state.count += 1;
    if (state.count >= this.maxFailures) {
      state.lockedUntil = now + this.lockMs;
      state.count = 0;
      state.windowStart = now;
    }
    this.failures.delete(key); // re-insert so Map order tracks recency for eviction
    this.failures.set(key, state);
    this.evict(now);
  }

  reset(key: string): void {
    this.failures.delete(key);
  }

  // Keys are attacker-chosen usernames, so the map must not grow without bound.
  private evict(now: number): void {
    if (this.failures.size <= MAX_TRACKED_KEYS) return;
    for (const [key, state] of this.failures) {
      if (state.lockedUntil <= now && now - state.windowStart > this.windowMs) this.failures.delete(key);
    }
    while (this.failures.size > MAX_TRACKED_KEYS) {
      const oldest = this.failures.keys().next().value;
      if (oldest === undefined) break;
      this.failures.delete(oldest);
    }
  }
}

/** Rejects a TOTP code whose time step was already used, so an observed code cannot be replayed. */
export class TotpReplayGuard {
  private readonly lastStep = new Map<string, number>();

  accept(userId: string, step: number): boolean {
    const previous = this.lastStep.get(userId);
    if (previous !== undefined && step <= previous) return false;
    this.lastStep.set(userId, step);
    return true;
  }
}
