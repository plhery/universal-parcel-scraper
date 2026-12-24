import type { CarrierResult } from '../result/index.js';

/** The most time a point's reads may take, out of the lookup's own. */
const POINT_TIMEOUT_MS = 8_000;
/** What the reads leave of the lookup's time, so that their end never becomes the lookup's. */
const RESERVE_MS = 500;
/** Under this a read is not started. */
const LEAST_MS = 500;
/** The parcels one carrier's memory holds. */
const PARCELS = 500;
/** The refused postcodes it holds for one of them. */
const REFUSED = 20;

/** What a carrier says about the point of a parcel, asked with a postcode. */
export interface PointAnswer {
  /** The point: its name, a new line, then its address. */
  point?: string;
  /** The postcode is not the parcel's. */
  refused?: boolean;
  /** How long to leave the parcel alone, whatever the postcode: while it is locked, or has no point to name yet. */
  restMs?: number;
}

interface Parcel {
  refused: Set<string>;
  restUntil: number;
  found?: { postcode: string; since: string; point: string };
}

/** The scan that brought the parcel to its point: the first of those that say it waits, from a history newest first. */
function waitingSince(result: CarrierResult): string {
  let since = '';
  for (const { stage, time, local_time: local } of result.events ?? []) {
    if (stage === 'ready_for_pickup') since = time ?? local ?? since;
    else if (stage && stage !== 'pending') break;
  }
  return since;
}

/** Drops the entries put in first, over `most`. */
function keepNewest(entries: Pick<Map<string, unknown>, 'keys' | 'size' | 'delete'>, most: number): void {
  for (const oldest of entries.keys()) {
    if (entries.size <= most) break;
    entries.delete(oldest);
  }
}

/**
 * The shop, locker or station where a parcel waits, for a carrier that names it only to a reader who gives the
 * delivery postcode. The point is asked after the history and never changes it: without a postcode, with a wrong
 * one, and when the reads fail or take too long, the history is the answer. A postcode the carrier refused is told
 * (`dpd_postcode_verified: false`), so that the reader can give another.
 *
 * The carrier's adapters in the process share one memory. A postcode the carrier refused is not asked again for that
 * parcel, since a carrier can lock a parcel after a few, and a point is given again from memory for the same
 * postcode while the parcel waits there. A restart forgets both.
 */
export class PostcodePoints {
  readonly #parcels = new Map<string, Parcel>();

  async add(result: CarrierResult, { number, postcode, remainingMs, signal }: {
    number: string; postcode: string | null; remainingMs: number; signal?: AbortSignal;
  }, ask: (postcode: string, timeoutMs: number) => Promise<PointAnswer>): Promise<CarrierResult> {
    if (!postcode || result.current_stage !== 'ready_for_pickup' || result.pickup_point) return result;
    const since = waitingSince(result);
    const known = this.#parcels.get(number);
    if (known?.found?.postcode === postcode && known.found.since === since) return { ...result, pickup_point: known.found.point };
    if (known?.refused.has(postcode)) return { ...result, dpd_postcode_verified: false };
    if (known && known.restUntil > Date.now()) return result;
    const timeoutMs = Math.min(POINT_TIMEOUT_MS, Math.floor(remainingMs - RESERVE_MS));
    if (timeoutMs < LEAST_MS) return result;
    let answer: PointAnswer;
    try {
      answer = await ask(postcode, timeoutMs);
    } catch {
      // Only the caller's own cancellation ends the lookup.
      signal?.throwIfAborted();
      return result;
    }
    const parcel = this.#parcels.get(number) ?? { refused: new Set(), restUntil: 0 };
    if (answer.refused) keepNewest(parcel.refused.add(postcode), REFUSED);
    if (answer.restMs) parcel.restUntil = Date.now() + answer.restMs;
    if (answer.point) parcel.found = { postcode, since, point: answer.point };
    // The parcels asked last are kept.
    this.#parcels.delete(number);
    this.#parcels.set(number, parcel);
    keepNewest(this.#parcels, PARCELS);
    if (answer.refused) return { ...result, dpd_postcode_verified: false };
    return answer.point ? { ...result, pickup_point: answer.point } : result;
  }
}
