import type { AdapterEnvironment } from '../../core/adapter/index.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { paused } from '../../core/runner/pause.js';
import { trustingIntermediates } from '../../core/transport/intermediates.js';
import { clean, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { transportOf } from '../../core/transport/transportOf.js';
import { isRecord } from '../../core/types.js';
import { SECTIGO_OV_R36 } from './certificate.js';
import { PROVIDER } from './parser.js';

/** DPD Portugal's list of its Pickup shops and lockers, which online shops load to offer them at checkout, without a key. */
export const DPD_PT_POINTS = 'https://webservices.chronopost.pt:7554/PUDOPoints/rest/PUDOPoints/Country/PT';
/** The list is whole or not at all, some two thousand points in ten seconds. */
const LIST_TIMEOUT_MS = 25_000;
const LIST_MAX_BYTES = 12_000_000;
const KEPT_MS = 24 * 60 * 60_000;
/** How long a list that could not be read is not asked again, so that each lookup does not wait for it. */
const FAILED_MS = 10 * 60_000;

// The server leaves out its certificate's intermediate.
const trusting = trustingIntermediates([SECTIGO_OV_R36]);

const key = (name: string): string => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** What the list tells about a point: its address, and when it is open. */
export interface DpdPtPoint { address: string; hours: PickupHours | null }

// The list's days from Monday on, as its fields end: "morningOpenHour2" to "6", then "S" and "D" for the weekend.
const DAYS = ['2', '3', '4', '5', '6', 'S', 'D'];
const HOUR = /^([01]\d|2[0-4])([0-5]\d)$/;

/** A day's openings, before and after the noon break: "0900" to "1300", then "1500" to "1900". Four zeros are no opening. */
function openingsOn(point: Record<string, unknown>, day: string): DayHours | null {
  const at = (field: string) => {
    const [, hour, minute] = HOUR.exec(clean(point[`${field}Hour${day}`], 8)) ?? [];
    return hour ? `${hour}:${minute}` : null;
  };
  const halves = [[at('morningOpen'), at('morningClose')], [at('afterNoonOpen'), at('afterNoonClose')]] as const;
  const openings = halves.filter(([from, until]) => from !== '00:00' || until !== '00:00');
  // Zeros at one end alone are a time nobody filled in, unless the day ends at midnight.
  const unfilled = openings.some(([from, until]) => !from || !until || until === '00:00' || (from === '00:00' && !['23:59', '24:00'].includes(until)));
  return unfilled ? null : dayHours(openings);
}

function hoursOf(point: Record<string, unknown>, readAt: Date): PickupHours | null {
  const week = DAYS.map(day => openingsOn(point, day));
  // A point without one opening has no hours in the list.
  if (!week.some(day => day?.length)) return null;
  return pickupHours({ time_zone: pointTimeZone('PT', clean(point.postalCode, 16)), read_at: readAt.toISOString(), week });
}

/** Each point the list names, by its name for comparison, or null for a name without an address or that several points share. */
export function readDpdPtPoints(reply: unknown, readAt = new Date()): Map<string, DpdPtPoint | null> {
  const points = new Map<string, DpdPtPoint | null>();
  const listed: unknown[] = isRecord(reply) && Array.isArray(reply.B2CPointsArr) ? reply.B2CPointsArr : [];
  for (const point of listed.filter(isRecord)) {
    const name = key(clean(point.name, 120)), street = clean(point.address, 200), city = clean(point.postalCodeLocation, 80);
    if (!name) continue;
    const address = street && city ? `${street}\n${clean(`${clean(point.postalCode, 16)} ${city}`)}` : null;
    const twin = points.get(name);
    if (points.has(name) && (twin?.address ?? null) !== address) {
      points.set(name, null);
      continue;
    }
    const hours = hoursOf(point, readAt);
    points.set(name, address ? { address, hours: twin && JSON.stringify(twin.hours) !== JSON.stringify(hours) ? null : hours } : null);
  }
  return points;
}

/** The list, read when a parcel first waits at a point and kept a day for the lookups after it. */
export class DpdPtPoints {
  #list: Promise<Map<string, DpdPtPoint | null> | null> | null = null;
  #until = 0;

  constructor(private readonly options: { fetcher?: typeof fetch | undefined; userAgent?: string | undefined; now?: () => number } = {}) {}

  /** The one point of this name, or nothing when there is none, there are several or the list takes longer than `timeoutMs`. */
  async find(name: string, { signal, timeoutMs }: { signal?: AbortSignal | undefined; timeoutMs: number }): Promise<DpdPtPoint | undefined> {
    if (timeoutMs <= 0) return undefined;
    const answered = new AbortController();
    try {
      // The list goes on loading for the next lookup when this one stops waiting for it.
      const list = await Promise.race([this.#read(), paused(timeoutMs, signal ? AbortSignal.any([signal, answered.signal]) : answered.signal).then(() => null)]);
      return list?.get(key(name)) ?? undefined;
    } finally {
      answered.abort();
    }
  }

  #read(): Promise<Map<string, DpdPtPoint | null> | null> {
    const now = (this.options.now ?? Date.now)();
    if (this.#list && now < this.#until) return this.#list;
    this.#until = now + KEPT_MS;
    return this.#list = this.#load().catch(() => {
      this.#until = now + FAILED_MS;
      return null;
    });
  }

  async #load(): Promise<Map<string, DpdPtPoint | null>> {
    const { bytes } = await fetchBounded(DPD_PT_POINTS, { headers: { Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: LIST_TIMEOUT_MS, maxBytes: LIST_MAX_BYTES, fetcher: trusting(this.options.fetcher) });
    const points = readDpdPtPoints(parseJsonBytes(bytes, PROVIDER));
    if (!points.size) throw new TypeError('DPD Portugal listed no pickup point');
    return points;
  }
}

const GLOBAL_FETCH = {};
const shared = new WeakMap<object, DpdPtPoints>();

/** The process's list for a transport, so that every lookup through it reads the list once a day. */
export function sharedDpdPtPoints({ fetcher, userAgent }: Pick<AdapterEnvironment, 'fetcher' | 'userAgent'> = {}): DpdPtPoints {
  const transport = transportOf(fetcher);
  const owner = transport ?? GLOBAL_FETCH;
  let points = shared.get(owner);
  if (!points) shared.set(owner, points = new DpdPtPoints({ fetcher: transport, userAgent }));
  return points;
}
