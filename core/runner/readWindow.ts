import { RateLimitedError } from '../errors/index.js';
import { HoldKind } from './holds.js';
import { paused } from './pause.js';

/** The time a read that waited for its turn keeps for the read itself. */
const READ_RESERVE_MS = 3_000;

/** The most read times a window keeps from a saved hold. */
const KEPT_READS = 100;

/**
 * When each window's reads went out, oldest first, by carrier and egress. A restart forgets them
 * unless the host keeps adapters' holds (`keepAdapterHolds`).
 */
const windows = new Map<string, number[]>();
const kept = new HoldKind('read-window', (key, until, value) => {
  if (!Array.isArray(value)) return;
  const now = Date.now();
  const saved = value.filter((sent): sent is number => typeof sent === 'number' && Number.isFinite(sent) && sent <= now && sent <= until);
  const sent = windowOf(key);
  // Concurrent reads can go out in one millisecond, so a time stands for as many reads as it is listed.
  // The saved list may hold reads this process already counts: each time keeps the larger count.
  const counts = new Map<number, number>();
  for (const list of [sent, saved]) {
    const own = new Map<number, number>();
    for (const at of list) own.set(at, (own.get(at) ?? 0) + 1);
    for (const [at, count] of own) counts.set(at, Math.max(counts.get(at) ?? 0, count));
  }
  const merged = [...counts].sort(([a], [b]) => a - b).flatMap(([at, count]) => Array<number>(count).fill(at)).slice(-KEPT_READS);
  sent.splice(0, sent.length, ...merged);
});

function windowOf(key: string): number[] {
  let sent = windows.get(key);
  if (!sent) windows.set(key, sent = []);
  return sent;
}

/**
 * A cap on how many reads one carrier receives from one egress in any window of time, for a carrier that
 * refuses an address once it asks more densely. Every tracker in the process that sends through the same
 * egress shares it. A read past the cap waits for its turn when the lookup's time allows; otherwise it fails
 * as our own pacing (rate_limited, self_paced) with the wait, and sends nothing.
 */
export class ReadWindow {
  readonly #sent: number[];

  /**
   * `key` names the carrier and egress; it is saved with the window's reads, so it holds no address or secret.
   * `within` is another window these reads count toward too, such as a shorter one several egresses share: a turn is
   * free when both have one.
   */
  constructor(private readonly provider: string, private readonly key: string, private readonly reads: number,
    private readonly windowMs: number, private readonly within?: ReadWindow) {
    this.#sent = windowOf(key);
  }

  /** How long until a turn is free: zero when one is now. */
  waitMs(): number {
    const now = Date.now();
    return this.#turn(now) - now;
  }

  /** Takes a turn for one read when one is free now, without waiting. */
  tryTake(): boolean {
    const now = Date.now();
    if (this.#turn(now) > now) return false;
    this.#count(now);
    return true;
  }

  /**
   * Takes a turn for one read, waiting for it when `remainingMs` leaves time for the read after the wait: `reserveMs`,
   * which a carrier with slow reads makes longer.
   */
  async take(remainingMs: number, signal?: AbortSignal, reserveMs = READ_RESERVE_MS): Promise<void> {
    const deadline = Date.now() + remainingMs - reserveMs;
    for (;;) {
      signal?.throwIfAborted();
      if (this.tryTake()) return;
      const now = Date.now();
      const turn = this.#turn(now);
      if (turn > deadline) throw this.#full(turn - now);
      if (!await paused(turn - now, signal)) throw this.#full(Math.max(1, turn - Date.now()));
      // Other waiters may have taken the available turns while this one slept.
    }
  }

  /** When the next turn is free, `now` at the earliest. */
  #turn(now: number): number {
    while (this.#sent.length && this.#sent[0]! <= now - this.windowMs) this.#sent.shift();
    const own = this.#sent.length < this.reads ? now : this.#sent[this.#sent.length - this.reads]! + this.windowMs;
    return Math.max(own, this.within ? this.within.#turn(now) : now);
  }

  #count(now: number): void {
    this.#sent.push(now);
    kept.save(this.key, now + this.windowMs, [...this.#sent]);
    if (this.within) this.within.#count(now);
  }

  #full(waitMs: number): RateLimitedError {
    return new RateLimitedError(this.provider, waitMs, `${this.provider} was read as often as its window allows; no read until a turn frees up`,
      { reason: 'self_paced' });
  }
}
