import type { CarrierResult } from '../result/index.js';
import { isRecord } from '../types.js';
import { HoldKind } from './holds.js';

/** The most time a point's reads may take, out of the lookup's own, unless the carrier's take longer. */
const POINT_TIMEOUT_MS = 8_000;
/** What the reads leave of the lookup's time, so that their end never becomes the lookup's. */
const RESERVE_MS = 500;
/** Under this a read is not started. */
const LEAST_MS = 500;
/** The parcels one carrier's memory holds. */
const PARCELS = 500;
/** The refused postcodes it holds for one of them. */
const REFUSED = 20;
/** How long a saved parcel is kept: longer than a point keeps one. */
const KEPT_MS = 14 * 86_400_000;

/** What a carrier says about the point of a parcel, asked with a postcode. */
export interface PointAnswer {
  /** The point: its name, a new line, then its address. */
  point?: string;
  /** The postcode is not the parcel's. */
  refused?: boolean;
  /** How long to leave the parcel alone, whatever the postcode: while it is locked, or has no point to name yet. */
  restMs?: number;
}

/** What is known of one parcel, whose postcodes are kept as tags. */
interface Parcel {
  refused: Set<string>;
  restUntil: number;
  found?: { postcode: string; since: string; point: string };
}

/** The parcels of each carrier that saves them, by tag. */
const saved = new Map<string, Map<string, Parcel>>();
const holds = new HoldKind('postcode-point', (key, _until, value) => {
  const [carrier, parcel] = key.split(' ');
  if (!carrier || !parcel || !isRecord(value) || parcelsOf(carrier).has(parcel)) return;
  const { refused, restUntil, found } = value;
  const point = isRecord(found) && [found.postcode, found.since, found.point].every((field) => typeof field === 'string')
    ? found as unknown as NonNullable<Parcel['found']> : undefined;
  parcelsOf(carrier).set(parcel, { restUntil: typeof restUntil === 'number' ? restUntil : 0, ...(point ? { found: point } : {}),
    refused: new Set(Array.isArray(refused) ? refused.filter((tag): tag is string => typeof tag === 'string') : []) });
});

function parcelsOf(carrier: string): Map<string, Parcel> {
  let parcels = saved.get(carrier);
  if (!parcels) saved.set(carrier, parcels = new Map<string, Parcel>());
  return parcels;
}

/** A tag that stands for a number or a postcode where it is kept, from which neither is read back. */
async function tagOf(...parts: string[]): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join(' '))));
  return btoa(String.fromCharCode(...digest.subarray(0, 18))).replace(/\+/g, '-').replace(/\//g, '_');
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
 * postcode while the parcel waits there. A restart forgets both, unless the carrier is named, for one whose point is
 * dear to ask, and the host keeps adapters' holds (`keepAdapterHolds`): numbers and postcodes are saved as tags.
 */
export class PostcodePoints {
  readonly #carrier: string | null;
  readonly #parcels: Map<string, Parcel>;
  readonly #timeoutMs: number;

  constructor({ carrier, timeoutMs = POINT_TIMEOUT_MS }: { carrier?: string; timeoutMs?: number } = {}) {
    this.#carrier = carrier ?? null;
    this.#parcels = carrier ? parcelsOf(carrier) : new Map<string, Parcel>();
    this.#timeoutMs = timeoutMs;
  }

  async add(result: CarrierResult, { number, postcode, remainingMs, signal }: {
    number: string; postcode: string | null; remainingMs: number; signal?: AbortSignal;
  }, ask: (postcode: string, timeoutMs: number) => Promise<PointAnswer>): Promise<CarrierResult> {
    if (!postcode || result.current_stage !== 'ready_for_pickup' || result.pickup_point) return result;
    const since = waitingSince(result);
    const [parcel, tag] = await Promise.all([tagOf(number), tagOf(number, postcode)]);
    const known = this.#parcels.get(parcel);
    if (known?.found?.postcode === tag && known.found.since === since) return { ...result, pickup_point: known.found.point };
    if (known?.refused.has(tag)) return { ...result, dpd_postcode_verified: false };
    if (known && known.restUntil > Date.now()) return result;
    const timeoutMs = Math.min(this.#timeoutMs, Math.floor(remainingMs - RESERVE_MS));
    if (timeoutMs < LEAST_MS) return result;
    let answer: PointAnswer;
    try {
      answer = await ask(postcode, timeoutMs);
    } catch {
      // Only the caller's own cancellation ends the lookup.
      signal?.throwIfAborted();
      return result;
    }
    const next = this.#parcels.get(parcel) ?? { refused: new Set<string>(), restUntil: 0 };
    if (answer.refused) keepNewest(next.refused.add(tag), REFUSED);
    if (answer.restMs) next.restUntil = Date.now() + answer.restMs;
    if (answer.point) next.found = { postcode: tag, since, point: answer.point };
    // The parcels asked last are kept.
    this.#parcels.delete(parcel);
    this.#parcels.set(parcel, next);
    keepNewest(this.#parcels, PARCELS);
    if (this.#carrier && (answer.refused || answer.restMs || answer.point)) {
      holds.save(`${this.#carrier} ${parcel}`, Date.now() + KEPT_MS, { ...next, refused: [...next.refused] });
    }
    if (answer.refused) return { ...result, dpd_postcode_verified: false };
    return answer.point ? { ...result, pickup_point: answer.point } : result;
  }
}
