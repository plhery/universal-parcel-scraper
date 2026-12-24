
import { DateTime } from 'luxon';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, EXPLICIT_OFFSET_PATTERN, explicitOffsetTime, firstOccurrence } from '../../core/time/index.js';
import { clean, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { countryName } from '../../places/trackingLocation.js';
import { mainZone } from '../../places/zones.js';
import { isSingaporePostReturn, singaporePostStatus } from './status.js';

const ENDPOINT = 'https://www.singpost.com/api/services/track-events';

export function normalizeSingaporePostNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^[A-Z0-9]{8,30}$/.test(number)) throw new InvalidInputError('Singapore Post', 'Singapore Post requires an alphanumeric parcel reference');
  return number;
}

function eventTime(value: unknown): Pick<CarrierEvent, 'time'> & { local_time?: string } {
  const raw = clean(value, 64);
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const parsed = explicitOffsetTime(raw);
    if (!parsed) throw new SchemaError('Singapore Post', 'Singapore Post returned an invalid event date');
    return { time: parsed.iso };
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) throw new SchemaError('Singapore Post', 'Singapore Post returned an invalid event date');
  const parsed = DateTime.fromISO(raw, { zone: 'UTC' });
  if (!parsed.isValid) throw new SchemaError('Singapore Post', 'Singapore Post returned an invalid event date');
  // Speedpost scans omit offsets, including destination events. Keep that
  // uncertainty and the portal's newest-first order rather than assign +08.
  return { local_time: parsed.toISO({ suppressMilliseconds: true, includeOffset: false }) };
}

// SingPost's mark on the scans it relays from the post abroad, and on its own despatch abroad and receipt of a return: no place.
const RELAYED_MARK = 'SGITEM';
// The despatch abroad, after which the relayed scans are the destination post's until the item comes back.
const DESPATCHED_ABROAD = 'DO';
// Singapore's offset, in minutes.
const SINGAPORE_OFFSET = 480;

/**
 * A scan the destination post reported, which SingPost writes on that post's wall clock with
 * Singapore's offset: a parcel's arrival in Norway at 19:14 there reads 19:14+08:00. Read in the
 * destination's zone, with its wall clock. Null for a clock under another
 * offset, or one that zone skips when its clocks go forward.
 */
function destinationClock(time: string, zone: string): Pick<CarrierEvent, 'time' | 'local_time' | 'time_zone' | 'time_zone_basis'> | null {
  const labeled = DateTime.fromISO(time, { setZone: true });
  if (!labeled.isValid || labeled.offset !== SINGAPORE_OFFSET) return null;
  const wall = labeled.toISO({ includeOffset: false, suppressMilliseconds: true });
  const placed = firstOccurrence(DateTime.fromISO(wall, { zone }));
  if (!placed.isValid || placed.toISO({ includeOffset: false, suppressMilliseconds: true }) !== wall) return null;
  return { time: placed.toISO({ suppressMilliseconds: true }), local_time: wall, time_zone: zone, time_zone_basis: 'destination' };
}

/**
 * Dates the scans the destination post reported, newest first as the portal lists them: those
 * SingPost marks as relayed after its despatch abroad and before the item comes back. They take the
 * destination's name as their place. A country of several zones lends the one most of its people keep:
 * the scans name no office, and the arrival at Jakarta's office of exchange has Jakarta's digits.
 */
function dateDestinationLeg(events: CarrierEvent[], destination: string): void {
  const zone = destination !== 'SG' ? mainZone(destination) : null;
  if (!zone) return;
  let abroad = false;
  for (const event of [...events].reverse()) {
    const code = event.provider_code ?? '';
    if (code === DESPATCHED_ABROAD || isSingaporePostReturn(code)) {
      abroad = code === DESPATCHED_ABROAD;
      continue;
    }
    if (!abroad || event.location !== RELAYED_MARK || !event.time) continue;
    const clock = destinationClock(event.time, zone);
    if (clock) Object.assign(event, clock, { location: countryName(destination, 'en') });
  }
}

/** A field of the item, which SingPost leaves empty or writes as a dash when it holds nothing. */
function filled(value: unknown, maxLength: number): string {
  const text = clean(value, maxLength);
  return text === '-' ? '' : text;
}

/** The delivery's words for where the postman left the item. */
const LEFT_IN = /^Item delivered to (letterbox)\.?$/i;

function isPlaceholderScan(raw: unknown): boolean {
  return isRecord(raw) && ['', '-'].includes(clean(raw.statusDescription, 8))
    && [raw.date, raw.location].every((value) => clean(value, 8) === '-');
}

export function parse(payload: unknown, trackingNumber: string): CarrierResult {
  const number = normalizeSingaporePostNumber(trackingNumber);
  if (!isRecord(payload) || payload.ok !== true || !Array.isArray(payload.items)) throw new SchemaError('Singapore Post');
  const matches = payload.items.filter((item) => isRecord(item) && clean(item.trackingNumber, 64).toUpperCase() === number);
  if (matches.length !== 1 || !isRecord(matches[0])) throw new SchemaError('Singapore Post', 'Singapore Post returned a different or ambiguous shipment');
  const item = matches[0];
  // Speedpost answers a missing item with one row of dashes, its status dashed or empty, instead of no rows.
  if (item.trackingNumberFound === 'false' && Array.isArray(item.events) && item.events.length <= 1
    && item.events.every(isPlaceholderScan)) throw new NotFoundError('Singapore Post');
  if (item.trackingNumberFound !== 'true' || !Array.isArray(item.events)) throw new SchemaError('Singapore Post');
  if (item.events.length === 0) throw new IndeterminateError('Singapore Post', 'Singapore Post returned no parcel scans');
  if (item.events.length > 500) throw new SchemaError('Singapore Post');
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const raw of item.events) {
    if (!isRecord(raw)) throw new SchemaError('Singapore Post');
    const description = clean(raw.statusDescription, 500);
    if (!description || description === '-') throw new SchemaError('Singapore Post', 'Singapore Post returned an empty scan');
    const time = eventTime(raw.date);
    const rawLocation = clean(raw.location, 200);
    const location = rawLocation === '-' ? '' : rawLocation;
    const code = clean(raw.eventDescription, 64) || clean(raw.aceStatusCode, 64);
    const key = JSON.stringify([time, description, location, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ ...time, description, location, ...(code ? { provider_code: code } : {}) });
  }
  // The portal lists newest first: from the scan that sends the item back on, its movements are the return's.
  let returning = false;
  for (const event of [...events].reverse()) {
    returning ||= isSingaporePostReturn(event.provider_code ?? '');
    const classified = singaporePostStatus(event.provider_code ?? '', event.description, returning);
    if (classified) event.stage = classified.stage;
    if (returning || classified?.stage === 'returned') event.provider_leg = 'return';
  }
  // A code, or Speedpost's name for the country.
  const country = countryCode(clean(item.destinationCountry, 60).replace(/\s*\(Peoples Rep\)$/i, ''));
  if (country) dateDestinationLeg(events, country);
  for (const event of events) if (event.location === RELAYED_MARK) event.location = '';
  const latest = events[0]!;
  const stage = latest.stage as Stage | undefined;
  const service = filled(item.serviceType, 120);
  const receiver = filled(item.recipientName, 160);
  const left = stage === 'delivered' ? LEFT_IN.exec(latest.description ?? '')?.[1] : undefined;
  return { status: stage ? languageStageStatus(stage) : 'unknown', ...(stage ? { current_stage: stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(service ? { service_name: service } : {}), ...(receiver ? { receiver_name: receiver } : {}),
    ...(left ? { delivery_note: left } : {}),
    ...(country ? { destination_country: country } : {}), events: events.slice(0, 100) };
}

export class SingaporePostTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeSingaporePostNumber(raw);
    const budgetMs = context.budgetMs ?? 15_000;
    if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new TypeError('Singapore Post timeout must be positive');
    context.signal?.throwIfAborted();
    try {
      const { bytes } = await fetchBounded(ENDPOINT, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) },
        body: JSON.stringify({ trackingNumber: number }),
      }, { provider: 'Singapore Post', timeoutMs: Math.max(1, Math.floor(budgetMs)), maxBytes: 1_000_000,
        fetcher: (input, init) => (this.options.fetcher ?? fetch)(input, { ...init,
          signal: AbortSignal.any([...(context.signal ? [context.signal] : []), ...(init?.signal ? [init.signal] : [])]) }),
      });
      context.signal?.throwIfAborted();
      return parse(parseJsonBytes(bytes, 'Singapore Post'), number);
    } catch (error) {
      if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) throw new TransportError('Singapore Post', 'Singapore Post tracking endpoint is unavailable', { cause: error });
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SingaporePostTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return { id: 'singapore-post', recordsSteps: true, steps: ['direct'], track: async (input, context = {}) => {
    // A number of another shape is refused before the lookup starts.
    normalizeSingaporePostNumber(input.number);
    return runSteps({ carrier: 'singapore-post', budgetMs: context.budgetMs ?? 15_000, signal: context.signal, recorder: environment.recorder },
      [{ id: 'direct', run: ({ signal, remainingMs }) => tracker.fetch(input.number, { signal, budgetMs: remainingMs }) }]);
  } };
};
