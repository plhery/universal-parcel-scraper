
/**
 * SunYou tracking.
 *
 * `sypost.net/queryTrack` is the keyless endpoint the public search page uses.
 * It answers with JSONP (`callbackName({...})`) rather than JSON and expects a
 * cache-busting `queryTime`, so the body is unwrapped before it is parsed.
 *
 * A shipment is returned in two legs — `result.origin` and
 * `result.destination` — each stamping its own timezone. Events are merged and
 * ordered by absolute instant, never by comparing wall-clock strings across
 * legs.
 */
import { randomInt } from 'node:crypto';
import { DateTime } from 'luxon';
import { lookupBudget, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { cleanScalar, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { detectCarrierMatch, isValidS10TrackingNumber } from '../../core/detection/index.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { countryCode } from '../../core/time/index.js';
import type { CarrierId } from '../../generated/catalog.js';
import { sunYouWording } from './identity.js';
import { sunYouEventStatus, sunYouStatus } from './status.js';

const PROVIDER = 'SunYou';
const UPSTREAM = 'SunYou tracking';
const QUERY_URL = 'https://sypost.net/queryTrack';
const JSONP_ENVELOPE = /^\s*\w+\(([\s\S]*)\)\s*;?\s*$/;
const EXPLICIT_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/;
const LEG_OFFSET = /^([+-])(\d{2}):?(\d{2})$/;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_EVENTS_TO_RETURN = 20;
const BASE_HEADERS = {
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
};

function record(value: unknown): JsonObject {
  return isRecord(value) ? value : {};
}

function recordArray(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The recipient's name and address; a street before the postcode and town goes on its own line. */
function recipient(item: JsonObject): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const name = cleanScalar(item.receiverName, 200);
  const address = cleanScalar(item.receiverAddress, 300).replace(/,\s*(?=[^,]*$)/, '\n');
  return { ...(/\p{L}/u.test(name) ? { receiver_name: name } : {}), ...(/[\p{L}\d]/u.test(address) ? { receiver_address: address } : {}) };
}

function comparableIdentifier(value: unknown): string {
  return text(value).toLocaleUpperCase('en-US').replace(/[^A-Z0-9]/g, '');
}

/**
 * The event's timestamp, with the leg's offset applied when the provider gives
 * one. This is not `core/time`'s `explicitOffsetTime`: that policy rejects a
 * value it cannot resolve, while SunYou's provider text must pass through
 * unchanged instead of disappearing — a naive string is still the only thing
 * the carrier said about that scan, and inventing a zone would be worse.
 */
function sunYouEventTime(event: JsonObject): string {
  const raw = text(event.createTime);
  if (!raw || EXPLICIT_OFFSET.test(raw)) return raw;
  // Origin/destination legs stamp their own zone (observed "+08:00" on origin
  // scans of a captured SYAE shipment). Honor an explicit offset instead of
  // comparing wall-clock strings across legs; without a usable offset the
  // provider text passes through unchanged — never invented.
  const zone = LEG_OFFSET.exec(text(event.timeZone));
  if (!zone) return raw;
  const parsed = DateTime.fromISO(
    `${raw.replace(' ', 'T')}${zone[1]}${zone[2]}:${zone[3]}`,
    { setZone: true },
  );
  return parsed.isValid ? parsed.toISO({ suppressMilliseconds: true }) ?? raw : raw;
}

function sunYouEventInstant(event: JsonObject): number {
  // fromISO needs the T separator; provider wall-clock strings use a space.
  const parsed = DateTime.fromISO(sunYouEventTime(event).replace(' ', 'T'), { setZone: true });
  return parsed.isValid ? parsed.toMillis() : Number.NEGATIVE_INFINITY;
}

// The last mile's scans, all made in the country the parcel goes to.
const LAST_MILE_SCAN = /^(?:HandoverLastMile|LastmileCenter|DeliveryStation|OutForDelivery|ReadyForPickup|Delivered)/;

/**
 * The office a scan was made at, which SunYou's page shows beside it, as town
 * then country. Each last-mile carrier words its own: "CA, ON, MISSISSAUGA",
 * "US,Miami, FL, US, 33166", "ANTIOCH, TN 37013", "Machelen, Belgium", "Milan
 * center". A bare number is an office no one can place. The country is the
 * scan's own or, for a last-mile scan without one, the destination.
 */
function sunYouPlace(event: JsonObject, destination: string): string {
  const parts = cleanScalar(event.office, 200).split(',').map((part) => part.trim()).filter(Boolean);
  if (!parts.some((part) => /\p{L}/u.test(part))) return '';
  const own = cleanScalar(event.country, 8).toUpperCase();
  const stated = /^[A-Z]{2}$/.test(own);
  const country = stated ? own : LAST_MILE_SCAN.test(text(event.eventCode)) ? destination : '';
  const isCountry = (part: string) => part === country || (part.length > 2 && countryCode(part) === country);
  const named = country ? parts.filter(isCountry).at(-1) : undefined;
  const place = country ? parts.filter((part) => !isCountry(part)) : parts;
  // "Luxembourg, LU" names a town and its country alike.
  if (!place.length && parts.length > 1) return parts.join(', ');
  // From the country down to the town, the town is last.
  if (named && isCountry(parts[0]!) && place.length > 1 && place.at(-1) === cleanScalar(event.city, 100)) place.unshift(place.pop()!);
  // bpost's offices carry their own number between their name and town: "Zoersel Mail, 10900, ZOERSEL, 2980".
  if (place.length === 4 && /^\d+$/.test(place[1]!) && /^\d+$/.test(place[3]!)) place.splice(1, 1);
  // Where the scan states no country, a place that ends with another country's name keeps that one.
  const elsewhere = !stated && !named && place.length > 1 && place.at(-1)!.length > 2 && countryCode(place.at(-1)) !== null;
  return [...place, ...(elsewhere ? [] : [named ?? country])].filter(Boolean).join(', ');
}

/** Unwraps the JSONP envelope the search page receives. */
export function parseSunYouEnvelope(body: string): unknown {
  const match = JSONP_ENVELOPE.exec(body);
  if (!match) {
    throw new SchemaError(PROVIDER, 'SunYou returned an invalid tracking response');
  }
  try {
    return JSON.parse(match[1]!);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'SunYou returned an invalid tracking response', { cause: error });
  }
}

/** Projects one unwrapped payload. Pure: the offline tests target this. */
export function parseSunYouTrackingResponse(value: unknown, trackingNumber: string): CarrierResult {
  const payload = record(value);
  if (!Array.isArray(payload.data)) {
    throw new SchemaError(PROVIDER, 'SunYou returned an invalid tracking response');
  }
  const items = recordArray(payload.data);
  if (items.length !== payload.data.length) {
    throw new SchemaError(PROVIDER, 'SunYou returned an invalid shipment entry');
  }
  if (items.length === 0) throw new SchemaError(PROVIDER, 'SunYou did not return a shipment entry');
  const requested = comparableIdentifier(trackingNumber);
  const identified = items.filter((candidate) => comparableIdentifier(candidate.orderNo));
  if (identified.length === 0) throw new SchemaError(PROVIDER, 'SunYou did not return a shipment identifier');
  const item = identified.find((candidate) => comparableIdentifier(candidate.orderNo) === requested);
  if (!item) throw new SchemaError(PROVIDER, 'SunYou returned a different shipment');
  const displayStatus = cleanScalar(item.displayStatus, 16);
  if (displayStatus === '0') throw new NotFoundError(PROVIDER);
  if (item.has !== true) throw new NotFoundError(PROVIDER);
  const result = record(item.result);
  const legs = [
    ...recordArray(record(result.origin).items),
    ...recordArray(record(result.destination).items),
  ];
  if (listsNewestFirst(legs.map((event) => ({ time: sunYouEventTime(event) }))) === false) legs.reverse();
  const allEvents = legs.sort((left, right) => sunYouEventInstant(right) - sunYouEventInstant(left));
  const displayed = sunYouStatus(displayStatus);
  const country = cleanScalar(item.dstCountry, 8).toUpperCase();
  const destination = /^[A-Z]{2}$/.test(country) ? country : '';
  const events = allEvents.slice(0, MAX_EVENTS_TO_RETURN).map((event, index): CarrierEvent => {
    const code = cleanScalar(event.eventCode, 64);
    const classified = sunYouEventStatus(code) ?? (index === 0 ? displayed : undefined);
    return {
      time: sunYouEventTime(event),
      location: sunYouPlace(event, destination),
      description: sunYouWording(text(event.content)),
      ...(code ? { provider_code: code } : {}),
      ...(classified ? { stage: classified.stage } : {}),
    };
  });
  const newest = events[0];
  const classified = (newest ? sunYouEventStatus(newest.provider_code ?? '') : undefined) ?? displayed;
  const handoff = comparableIdentifier(item.trackingNumber);
  const delivery = handoff && handoff !== requested && handoff.length <= 40 ? handoff : '';
  const partner = delivery ? lastMile(item, delivery, destination) : undefined;
  return {
    status: classified?.status ?? 'in_transit',
    ...(classified ? { current_stage: classified.stage } : {}),
    last_status_text: sunYouWording(text(item.lastContent)) || newest?.description || '',
    // The shipment's lastUpdate is a wall clock with no zone; the newest scan carries its leg's offset.
    last_update: newest?.time || text(item.lastUpdate) || null,
    expected_delivery: null,
    ...(classified?.stage === 'delivered' && newest?.stage === 'delivered' && EXPLICIT_OFFSET.test(newest.time ?? '')
      ? { delivered_at: newest.time } : {}),
    ...(delivery ? { delivery_tracking_number: delivery, ...(partner ? { delivery_carrier: partner } : {}) } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...recipient(item),
    events,
  };
}

/**
 * The last-mile carrier SunYou names beside its reference. The catalog must
 * know the name or site, and that carrier's own detection must offer the
 * reference. For postal items SunYou names the post it exports through, such
 * as China Post for a parcel to Japan: a carrier is named only when it serves
 * the destination, and never for a postal number issued in another country.
 * A name the catalog cannot place there, "GOFO" with the site of its network in the
 * United States or "correos" with Chile's, leaves it to the reference when one
 * carrier's rules claim it at high confidence.
 * The hand-off then goes by the destination's national post where the catalog
 * has one, else by the number's issuer.
 */
function lastMile(item: JsonObject, reference: string, destination: string): string | undefined {
  if (!destination) return undefined;
  if (isValidS10TrackingNumber(reference) && reference.slice(-2) !== destination) return undefined;
  const name = cleanScalar(item.carrierName, 80);
  const carrier = carrierIdFromPartner(name, cleanScalar(item.carrierWebsite, 200));
  if (carrier === 'sunyou') return undefined;
  const serves = (id: string): boolean => CARRIER_DEFINITIONS[id as CarrierId]?.countries?.includes(destination) ?? false;
  const match = detectCarrierMatch(reference);
  if (carrier && serves(carrier)) return (match.candidates as string[]).includes(carrier) ? carrier : undefined;
  return name && match.confidence === 'high' && !['unknown', 'sunyou'].includes(match.carrier) && serves(match.carrier) ? match.carrier : undefined;
}

/**
 * The S10 number a number typed with one letter after it holds, when its check digit holds: SunYou's tracker
 * knows a parcel to Chile under its S10 number and not with the letter after it.
 */
export function sunYouSerial(trackingNumber: string): string | undefined {
  const serial = /^([A-Z]{2}\d{9}[A-Z]{2})[A-Z]$/.exec(trackingNumber.trim().toUpperCase())?.[1];
  return serial && isValidS10TrackingNumber(serial) ? serial : undefined;
}

export class SunYouTracker {
  private readonly fetcher: typeof fetch | undefined;
  private readonly recorder: StepRecorder;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  constructor(options: { fetcher?: typeof fetch; recorder?: StepRecorder; timeoutMs?: number; userAgent?: string } = {}) {
    this.fetcher = options.fetcher;
    this.recorder = options.recorder ?? NOOP_RECORDER;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.userAgent = userAgentOf(options.userAgent);
  }

  async fetch(trackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const budget = lookupBudget(context, this.timeoutMs);
    const read = async (number: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> => {
      const queryTime = `${Date.now()}-${randomInt(10_000, 100_000)}`;
      const { bytes } = await fetchBounded(
        `${QUERY_URL}?${new URLSearchParams({
          queryTime,
          toLanguage: 'en_US',
          trackNumber: number,
        })}`,
        {
          signal,
          headers: { ...BASE_HEADERS, 'User-Agent': this.userAgent, Referer: 'https://sypost.net/search' },
        },
        { provider: UPSTREAM, timeoutMs: Math.min(this.timeoutMs, remainingMs), fetcher: this.fetcher },
      );
      return parseSunYouTrackingResponse(parseSunYouEnvelope(decodeText(bytes)), number);
    };
    const serial = sunYouSerial(trackingNumber);
    return runSteps({ carrier: 'sunyou', budgetMs: budget.remainingMs(), signal: budget.signal, recorder: this.recorder }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(trackingNumber, signal, remainingMs) },
      // A number the tracker does not know, typed with a letter after a whole S10 number, is asked as that S10 number.
      // Its not-found agrees with the first, whose answer stands.
      ...(serial ? [{
        id: 'serial',
        recovers: (error: unknown) => error instanceof NotFoundError,
        run: ({ signal, remainingMs, previousError }: { signal: AbortSignal; remainingMs: number; previousError: unknown }) =>
          read(serial, signal, remainingMs).catch((error: unknown) => { throw error instanceof NotFoundError ? previousError : error; }),
      }] : []),
    ]);
  }
}

/** Kept for the host's legacy dispatch chain until it is deleted. */
export async function fetchSunYou(trackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
  return new SunYouTracker().fetch(trackingNumber, context);
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SunYouTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'sunyou', recordsSteps: true,
    // One keyless GET, and a second for the S10 number a number typed with a letter after it holds.
    steps: ['direct', 'serial'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context)),
  };
};
