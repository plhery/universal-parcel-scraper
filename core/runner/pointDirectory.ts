import type { CarrierResult } from '../result/index.js';

/** The most time a directory's read may take, out of the lookup's own. */
const READ_TIMEOUT_MS = 5_000;
/** Kept of the lookup's time, so a directory that hangs doesn't cost the history already read. */
const RESERVE_MS = 500;
/** Under this a read is not started. */
const LEAST_MS = 1_000;
/** How long a directory's answer serves: a point's address seldom changes. */
const KEPT_MS = 24 * 3_600_000;
/** How long a directory that failed is left alone. */
const REST_MS = 10 * 60_000;
/** A timer can fire a moment early. */
const TIMER_SLACK_MS = 20;
/** The answers one directory's memory holds. */
const ANSWERS = 500;

export interface PointRequest {
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * A carrier's public directory of its offices, shops and lockers: a list read whole, or one point asked by its id.
 * What it answered is kept for a day, so the parcels that wait and their later checks share one read, and one that
 * failed is not asked again for ten minutes, unless the lookup had less than a read's time left and used it up.
 * A carrier that gives its reads less than five seconds says so as `readMs`.
 */
export class PointDirectory<T> {
  readonly #answers = new Map<string, { answer?: T; until: number }>();

  constructor(private readonly load: (request: PointRequest, id: string) => Promise<T>, private readonly readMs = READ_TIMEOUT_MS) {}

  async read(request: PointRequest, id = ''): Promise<T | undefined> {
    const held = this.#answers.get(id);
    if (held && held.until > Date.now()) return held.answer;
    const started = performance.now();
    try {
      const answer = await this.load(request, id);
      this.#keep(id, { answer, until: Date.now() + KEPT_MS });
      return answer;
    } catch (error) {
      // A lookup that was cancelled says nothing about the directory.
      request.signal?.throwIfAborted();
      const cutShort = request.timeoutMs < this.readMs && performance.now() - started >= request.timeoutMs - TIMER_SLACK_MS;
      if (!cutShort) this.#keep(id, { until: Date.now() + REST_MS });
      throw error;
    }
  }

  #keep(id: string, entry: { answer?: T; until: number }): void {
    this.#answers.delete(id);
    this.#answers.set(id, entry);
    while (this.#answers.size > ANSWERS) this.#answers.delete(this.#answers.keys().next().value!);
  }
}

/**
 * The result with its pickup point as `read` gives it, for a carrier whose history names the point and whose
 * directory holds the address. It is asked while the parcel waits there, after the history, in the time the lookup has
 * left, and never changes the rest: when it fails, takes too long or does not know the point, the history stands.
 */
export async function withPointAddress(result: CarrierResult, { leftMs, signal }: { leftMs: number; signal?: AbortSignal },
  read: (point: string, request: PointRequest) => Promise<string | null | undefined>): Promise<CarrierResult> {
  const point = result.pickup_point;
  const timeoutMs = Math.min(READ_TIMEOUT_MS, Math.floor(leftMs - RESERVE_MS));
  if (!point || result.current_stage !== 'ready_for_pickup' || timeoutMs < LEAST_MS) return result;
  try {
    const found = await read(point, { timeoutMs, signal });
    return found ? { ...result, pickup_point: found } : result;
  } catch {
    // Only the caller's own cancellation ends the lookup.
    signal?.throwIfAborted();
    return result;
  }
}
