/**
 * PostPlus's tracker. The tracking page at post.plus asks `GET /api/tracking/search?code=` for up to ten
 * numbers and reads a list of parcels: the parcel's numbers (`parcelNr`, `manifestParcelNr`,
 * `senderParcelNr`), its destination country, the carrier it is handed to (`carrier`, `carrierUrl`, and
 * `carrierParcelNr` for that carrier's number) and its events (`eventTime`, `eventCode`, `eventCategory`,
 * `eventMessage`, `eventLocation`). A number it does not know gets `[]`, which the page words "No scans
 * found". A refused request gets `{ "error": … }` with an HTTP error status.
 *
 * Event times are ISO with their offset; the page's script also reads one without, which stays a wall
 * clock.
 */
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError,
  TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { isPostPlusNotice, postPlusStage, RETURN_CODES, statusMap } from './status.js';

export { statusMap } from './status.js';

export const PROVIDER = 'PostPlus';
// A parcel's reply is a few kilobytes.
export const POSTPLUS_MAX_BYTES = 512 * 1024;
const MAX_PARCELS = 20;
const MAX_EVENTS = 300;
// The tracking page's own check, 4 to 40 letters, digits, hyphens and underscores, with a digit.
const NUMBER = /^(?=[A-Z_-]*\d)[A-Z0-9_-]{4,40}$/;
// "2026-04-27T13:43:30+03:00", seconds, fractions and the offset optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?$/;
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required|Access Denied)|_cf_chl_opt|cf-turnstile|captcha|awswaf/i;
// The airports the page names; another place code stays as it comes.
const AIRPORTS: ReadonlyMap<string, string> = new Map([
  ['AMS', 'Amsterdam (AMS)'], ['BEG', 'Belgrade (BEG)'], ['OTP', 'Bucharest (OTP)'], ['TAS', 'Tashkent (TAS)'],
]);
const REGIONS = new Intl.DisplayNames(['en'], { type: 'region' });

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A PostPlus number, upper case and without spaces, in the shape the tracking page sends. */
export function normalizePostPlusNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits, hyphens and underscores`);
  return number;
}

/** An event's time: its instant with the offset it states, else its wall clock; null when it is no real time. */
function readClock(value: unknown): { at: Pick<CarrierEvent, 'time' | 'local_time'>; order: number } | null {
  const raw = text(value, 40);
  const match = CLOCK.exec(raw);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const order = Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0));
  const check = new Date(order);
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  if (match[7]) {
    const stated = explicitOffsetTime(raw);
    return stated ? { at: { time: stated.iso }, order: stated.timestamp } : null;
  }
  return { at: { local_time: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` }, order };
}

/** An event's place: a country by its English name, an airport the page names, or the code as it comes. */
function placeOf(value: unknown): string | undefined {
  const raw = text(value, 120);
  // PostPlus's own hub, which the page names only as a sorting hub, and a pickup point given by its number alone.
  if (!raw || raw.toUpperCase() === 'PPLUS' || /^\d+$/.test(raw)) return undefined;
  const region = /^([A-Z]{2})_?$/.exec(raw)?.[1];
  const country = region ? countryCode(region) : null;
  if (country) return REGIONS.of(country) ?? country;
  return AIRPORTS.get(raw) ?? raw;
}

/**
 * The locker or shop the parcel waits at, or was collected from: the place of the event that put it there, when the
 * parcel has not moved on since except to be collected. A country, an airport or a bare code is no such place.
 */
function pickupPoint(moving: readonly CarrierEvent[]): string | undefined {
  const waiting = moving[0]?.stage === 'delivered' ? moving[1] : moving[0];
  const place = waiting?.stage === 'ready_for_pickup' ? waiting.location ?? '' : '';
  return /\p{Ll}/u.test(place) && !countryCode(place) && ![...AIRPORTS.values()].includes(place) ? place : undefined;
}

/**
 * The carrier PostPlus hands the parcel to and that carrier's number, when it is not the number asked.
 * The carrier is named only when the reply's name or https link is one catalog carrier's. With another
 * number, that carrier's own rule must claim the whole number, which stays without a carrier otherwise.
 */
function handoff(parcel: Record<string, unknown>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const reference = squeeze(text(parcel.carrierParcelNr, 64));
  if (!/^[A-Z0-9]{4,40}$/.test(reference)) return {};
  const link = text(parcel.carrierUrl, 500);
  const named = carrierIdFromPartner(text(parcel.carrier, 80), link.startsWith('https://') ? link : '');
  const partner = named === 'postplus' ? undefined : named;
  if (reference === number) return partner ? { delivery_carrier: partner } : {};
  const match = partner ? detectCarrierMatch(reference) : undefined;
  return match?.confidence === 'high' && match.carrier === partner
    ? { delivery_carrier: partner, delivery_tracking_number: reference } : { delivery_tracking_number: reference };
}

/** The error a refusal's `error` names: the page's own messages for a bad number, a foreign caller, a pause or an outage. */
function refusal(error: string, status: number): Error {
  if (error === 'rate_limited') return new RateLimitedError(PROVIDER);
  if (error === 'forbidden') return new TransportError(PROVIDER, `${PROVIDER} refused a lookup that does not come from its pages`, { status });
  if (error === 'not_configured') return new TransportError(PROVIDER, `${PROVIDER} tracking is unavailable`, { status });
  // invalid_code or missing_code for a number in the page's own shape: the service's check changed.
  return new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status });
}

interface Scan { event: CarrierEvent; code: string; notice: boolean; order: number; index: number }

/**
 * The reply for one number, with the HTTP status it came with: the parcel listed under it, its events
 * newest first, staged by their codes, and the delivery carrier's number.
 */
export function parsePostPlusReply(body: string, raw: string, status = 200): CarrierResult {
  const number = normalizePostPlusNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    if (status === 200 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (isRecord(reply) && typeof reply.error === 'string') throw refusal(reply.error, status);
  if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
  if (!Array.isArray(reply) || reply.length > MAX_PARCELS || !reply.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  }
  if (!reply.length) throw new NotFoundError(PROVIDER);
  const numbersOf = (parcel: Record<string, unknown>) => ['parcelNr', 'manifestParcelNr', 'senderParcelNr', 'carrierParcelNr']
    .map((field) => squeeze(text(parcel[field], 64))).filter(Boolean);
  const listed = reply.filter((parcel) => numbersOf(parcel).includes(number));
  if (!listed.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  if (listed.length > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} listed more than one parcel under the number`);
  const parcel = listed[0]!;
  const rows = parcel.events ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of events`);
  const partner = handoff(parcel, number);

  const seen = new Set<string>();
  const scans: Scan[] = [];
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const code = text(row.eventCode, 80);
    const category = text(row.eventCategory, 40);
    const message = text(row.eventMessage, 300);
    // The page shows the message, else the code.
    const description = message || code;
    if (!description) return;
    const clock = readClock(row.eventTime);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const location = placeOf(row.eventLocation);
    const key = JSON.stringify([clock.at, code, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const staged = postPlusStage(code, category, message);
    scans.push({
      event: { ...clock.at, description, ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
        ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) },
      code, notice: isPostPlusNotice(code, category), order: clock.order, index,
    });
  });
  if (!scans.length) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed', deliveryCarrier: partner.delivery_carrier,
      deliveryTrackingNumber: partner.delivery_tracking_number });
  }

  // Oldest first, the reply's order breaking ties. From the first return on, the page reads every
  // movement as the trip back to the sender, its delivery the return's end.
  scans.sort((a, b) => a.order - b.order || a.index - b.index);
  let returning = false;
  for (const scan of scans) {
    if (scan.notice) continue;
    if (RETURN_CODES.has(scan.code)) {
      returning = true;
      scan.event.return_state = 'under_way';
    } else if (returning && scan.event.stage) Object.assign(scan.event, onReturnLeg(scan.event.stage as Stage));
  }
  scans.reverse();
  const events = scans.map(({ event }) => event);
  const newest = events[0]!;
  // Notices keep the stage of the event before them, and the page leaves them out of its summary.
  const moving = scans.filter(({ notice }) => !notice).map(({ event }) => event);
  const lead = leadingScan(moving, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const point = pickupPoint(moving);
  const country = text(parcel.destinationCountry, 8);
  const destination = /^[A-Z]{2}$/.test(country) ? countryCode(country) : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: (moving[0] ?? newest).description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...partner,
    events,
  };
}
