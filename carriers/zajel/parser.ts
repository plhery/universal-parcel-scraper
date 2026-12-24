/**
 * Zajel's results page asks two services. The tracking service, `/api/track?q={number}&type=awb`,
 * gives the shipment: its number, its current status as a code and a label, its service and a
 * timeline of fixed steps, each dated by its day once done. The prepaid booking service,
 * `/services/prepaid/api/shipments/tracking?referenceNumber={number}`, gives the shipment's scans,
 * each with a wall clock and the Zajel site that made it; the page shows those in place of the
 * timeline when there are any. A number the tracking service does not hold gets HTTP 502 with
 * "Unexpected end of JSON input", and the booking service HTTP 204.
 *
 * Both replies name the sender and the recipient, with their addresses and phone numbers. The page
 * shows the names, the recipient's town, the weight and who took the parcel to everyone, and an
 * address or a phone only once the visitor types the recipient's phone digits: those stay out, as
 * do the destination's coordinates, the delivery's notes, which the page never shows, and the
 * signature images.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { zajelCode, zajelStage } from './status.js';

export const PROVIDER = 'Zajel';
export const ZAJEL_MAX_BYTES = 512 * 1024;
/** What the tracking service answers, with HTTP 502, for a number it does not hold. */
export const MISSING_MESSAGE = 'Unexpected end of JSON input';
// Air waybills seen are a letter prefix and digits, as EID and nine digits and a Z, or digits alone.
const NUMBER = /^(?=.*\d)[A-Z0-9]{6,20}$/;
const MAX_SCANS = 200;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?$/;
const OFFSET_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
// The timeline's days, as "Jun 19, 2026" or "18 Jun 2026", and the delivery's time, as "6:01 PM".
const DAY_FORMATS = ['LLL d, yyyy', 'd LLL yyyy'];
const TIME_OF_DAY = /^(\d{1,2}):(\d{2})\s*([AP]M)$/i;
// Bot checks and block pages a CDN or firewall could put in place of the JSON.
const BLOCKED = /_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|_Incapsula_Resource|AwsWafIntegration|awswaf\.com|<title>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden)/i;
// The timeline's steps in the order they happen, to order the steps of one day.
const STEP_ORDER = ['pickup_awaited', 'pickup_scheduled', 'pickup_completed', 'inscan_at_hub', 'reached_at_hub', 'accept',
  'out_for_delivery', 'delivered', 'rto', 'rto_delivered', 'returned_successfully'];

/** A Zajel air waybill in upper case, without spaces or separators. */
export function normalizeZajelNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} air waybills are six to twenty letters and digits`);
  return number;
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

/** A reply's JSON, or the block page that stands in its place. */
export function zajelJson(body: string, what: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    if (BLOCKED.test(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a bot check`);
    return invalid(`${PROVIDER} returned malformed ${what}`);
  }
}

/** Whether the tracking service's error reply is the one it gives a number it does not hold. */
export function isMissingReply(body: string): boolean {
  try {
    const data = JSON.parse(body) as unknown;
    return isRecord(data) && data.message === MISSING_MESSAGE;
  } catch {
    return false;
  }
}

/** A day of the timeline as an ISO date, or nothing when it has none. */
function dayOf(label: unknown): string | null {
  const text = clean(label, 40);
  if (!text) return null;
  for (const format of DAY_FORMATS) {
    const day = DateTime.fromFormat(text, format, { locale: 'en-US' });
    if (day.isValid) return day.toISODate();
  }
  return invalid(`${PROVIDER} returned an unreadable timeline date`);
}

/** The delivery's wall clock, from the proof of delivery's day and time, when both read. */
function deliveryClock(proof: unknown): string | null {
  if (!isRecord(proof)) return null;
  const day = dayOf(proof.deliveryDate);
  const time = TIME_OF_DAY.exec(clean(proof.deliveryTime, 12));
  if (!day || !time) return day;
  const hour = Number(time[1]) % 12 + (time[3]!.toUpperCase() === 'PM' ? 12 : 0);
  const minute = Number(time[2]);
  if (Number(time[1]) < 1 || Number(time[1]) > 12 || minute > 59) invalid(`${PROVIDER} returned an unreadable delivery time`);
  return `${day}T${String(hour).padStart(2, '0')}:${time[2]}`;
}

function scan(code: string, description: string, clock: Pick<CarrierEvent, 'time' | 'local_time'>, location: string): CarrierEvent {
  const staged = zajelStage(code, description);
  return {
    ...clock, description,
    ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    ...(code === 'rto' ? { return_state: 'under_way' as const } : {}),
  };
}

/** The booking service's scans, newest first, or none when it holds none. */
export function readZajelScans(body: string): CarrierEvent[] {
  if (!body.trim()) return [];
  const data = zajelJson(body, 'scans');
  if (!isRecord(data)) invalid(`${PROVIDER} returned an invalid scan list`);
  if (data.shipmentEvents == null) return [];
  if (!Array.isArray(data.shipmentEvents) || data.shipmentEvents.length > MAX_SCANS) invalid(`${PROVIDER} returned an invalid scan list`);
  const scans = data.shipmentEvents.map((row: unknown): CarrierEvent => {
    if (!isRecord(row)) invalid(`${PROVIDER} returned an invalid scan`);
    const kind = clean(row.statusExternal, 80) || clean(row.type, 80);
    const description = clean(row.customerUpdate, 200) || clean(row.type, 200);
    if (!description) invalid(`${PROVIDER} returned a scan without a status`);
    const at = clean(row.eventTime, 40);
    const wall = WALL_CLOCK.exec(at);
    const zoned = OFFSET_CLOCK.test(at) ? DateTime.fromISO(at, { setZone: true }) : null;
    if (!wall && !zoned?.isValid) invalid(`${PROVIDER} returned a scan with an unreadable time`);
    if (wall && !DateTime.fromISO(wall[1]!).isValid) invalid(`${PROVIDER} returned a scan with an unreadable time`);
    const clock = wall ? { local_time: wall[1]! } : { time: zoned!.toISO({ suppressMilliseconds: true })! };
    return scan(zajelCode(kind), description, clock, clean(row.currentLocation, 80));
  });
  // Newest first, as the page shows them; scans of one instant keep their order.
  const at = (event: CarrierEvent) => event.time ? Date.parse(event.time) : Date.parse(`${event.local_time}Z`);
  return scans.map((event, index) => ({ event, index })).sort((a, b) => at(b.event) - at(a.event) || a.index - b.index).map(({ event }) => event);
}

/** The timeline's steps done with a day, newest first; the delivery with its time when the proof gives it. */
function timelineScans(steps: unknown[], proof: unknown): CarrierEvent[] {
  const done = steps.flatMap((row): CarrierEvent[] => {
    if (!isRecord(row)) invalid(`${PROVIDER} returned an invalid timeline step`);
    if (row.done !== true) return [];
    const code = zajelCode(clean(row.status, 80));
    const description = clean(row.label, 200);
    const day = dayOf(row.dateLabel);
    if (!description || !day) return [];
    const delivered = code === 'delivered' ? deliveryClock(proof) : null;
    const local = delivered?.startsWith(day) ? delivered : day;
    return [scan(code, description, { local_time: local }, clean(row.location, 80))];
  });
  const rank = (event: CarrierEvent) => STEP_ORDER.indexOf(event.provider_code ?? '');
  return done.sort((a, b) => b.local_time!.slice(0, 10).localeCompare(a.local_time!.slice(0, 10)) || rank(b) - rank(a));
}

/** The parties, the weight, the recipient's town and country and, once delivered, who took the parcel, as the page shows them to everyone. */
function shipmentDetails(data: Record<string, unknown>, delivered: boolean): Partial<CarrierResult> {
  const of = (key: string, field: string) => (isRecord(data[key]) ? clean(data[key][field], 120) : '');
  const [sender, recipient, taker] = [of('sender', 'name'), of('receiver', 'name'), delivered ? of('proofOfDelivery', 'receivedBy') : ''];
  const weight = isRecord(data.service) ? data.service.weightKg : null;
  // "DUBAI, UNITED ARAB EMIRATES".
  const places = clean(data.destination, 120).split(',').map((part) => part.trim());
  const country = countryCode(places.pop()!);
  const town = country ? places.filter(Boolean).join(', ') : '';
  return {
    ...(sender ? { sender_name: sender } : {}), ...(recipient ? { receiver_name: recipient } : {}), ...(taker ? { signed_by: taker } : {}),
    ...(typeof weight === 'number' && weight > 0 && weight < 5_000 ? { weight_kg: weight } : {}),
    ...(country ? { destination_country: country } : {}), ...(town ? { receiver_address: town } : {}),
  };
}

/**
 * The shipment the tracking service returns for the whole air waybill, with the booking service's
 * scans when it has any, else the timeline's dated steps.
 */
export function parseZajel(trackBody: string, scans: CarrierEvent[] | null, raw: string): CarrierResult {
  const number = normalizeZajelNumber(raw);
  const data = zajelJson(trackBody, 'tracking JSON');
  if (!isRecord(data) || typeof data.trackingNumber !== 'string') invalid(`${PROVIDER} returned an invalid shipment`);
  if (normalizeTrackingNumber(data.trackingNumber) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another air waybill`);
  }
  if (!Array.isArray(data.timeline)) invalid(`${PROVIDER} returned a shipment without a timeline`);
  const events = scans?.length ? scans : timelineScans(data.timeline as unknown[], data.proofOfDelivery);
  const code = zajelCode(clean(data.status, 80));
  const label = clean(data.statusLabel, 200);
  if (!label && !events.length) throw new NoHistoryError(PROVIDER);

  // The status the reply names, by its code, else its label, else the newest scan's.
  const newest = events[0];
  const named = code || label ? zajelStage(code, label) : null;
  const staged: ClassifiedWording | null = named
    ?? (newest?.stage ? { stage: newest.stage, source: newest.stage_source ?? 'carrier_map' } as ClassifiedWording : null);
  const service = isRecord(data.service) ? clean(data.service.serviceType, 80) : '';
  return {
    status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    ...(code === 'rto' ? { return_state: 'under_way' as const } : {}),
    last_status_text: label || newest?.description || null,
    last_update: newest?.time ?? null,
    ...(newest?.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...shipmentDetails(data, staged?.stage === 'delivered'),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
