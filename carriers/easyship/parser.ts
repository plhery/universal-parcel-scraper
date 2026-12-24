import { DateTime } from 'luxon';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber, validTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Easyship';
export const EASYSHIP_PAGE = 'https://www.trackmyshipment.co/shipment-tracking/';
export const EASYSHIP_API = 'https://api.easyship.com/api/v1/track/';
/** The TRAWL helper's bound on the reply it passes on. */
export const EASYSHIP_MAX_BYTES = 512_000;
// Easyship's shipment id: ES, the origin country's code and digits, as its pages and labels print it.
const NUMBER = /^ES[A-Z]{2}\d{6,14}$/;
const MAX_CHECKPOINTS = 300;
const BLOCKED = /_cf_chl_opt|cf-chl-|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
// The API's answer to a lookup whose reCAPTCHA token it refuses or misses.
const REFUSED = /^Something went wrong\. Please refresh the page and try again\.?$/i;
// Its scan clocks carry a Z, but the tracking page prints the same digits as each scan's time.
const CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,6})?Z$/;

export function normalizeEasyshipNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Easyship requires its complete shipment id, such as ESUS and nine digits');
  return number;
}

export const easyshipTrackingUrl = (raw: string): string => EASYSHIP_PAGE + normalizeEasyshipNumber(raw);
export const easyshipLookupUrl = (raw: string): string => EASYSHIP_API + normalizeEasyshipNumber(raw);

export function isEasyshipBlockPage(body: string): boolean {
  return BLOCKED.test(body.slice(0, 64_000));
}

function scanClock(value: unknown): string {
  const match = typeof value === 'string' ? CLOCK.exec(value) : null;
  if (!match || !DateTime.fromISO(match[1]!, { zone: 'UTC' }).isValid) throw new SchemaError(PROVIDER, 'Easyship returned an invalid scan clock');
  return match[1]!;
}

function stageOf(message: string): { stage: Stage; source: string } | null {
  const worded = classifyWording(message, 'in_transit');
  return worded.source === 'none' ? null : { stage: worded.stage, source: worded.source };
}

/** The day Easyship expects the delivery, until the parcel is delivered or back with its sender. */
function expectedDay(value: unknown, stage: Stage | undefined): string | null {
  const day = typeof value === 'string' && stage !== 'delivered' && stage !== 'returned' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  return day ? calendarDay(Number(day[1]), Number(day[2]), Number(day[3])) : null;
}

/** The delivery partner Easyship names, when it gives the parcel a number of its own. */
function handoff(payload: Record<string, unknown>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const courier = clean(payload.courier_name, 80), partner = courier ? carrierIdFromName(courier) : undefined;
  const tracking = typeof payload.tracking_number === 'string' ? normalizeTrackingNumber(payload.tracking_number) : '';
  return partner && partner !== 'easyship' && tracking && tracking !== number && validTrackingNumber(tracking)
    ? { delivery_carrier: partner, delivery_tracking_number: tracking } : {};
}

/**
 * The bound shipment's scans, as the courier wrote them, on the clocks the page prints, and the
 * courier Easyship hands it to. The helper has already left the seller, insurance, destination
 * town, postcodes and coordinates behind.
 */
export function parseEasyship(payload: unknown, raw: string): CarrierResult {
  const number = normalizeEasyshipNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Easyship returned an invalid tracking reply');
  if (!Object.hasOwn(payload, 'easyship_shipment_id')) {
    if (payload.status === 'Shipment is not found') throw new NotFoundError(PROVIDER);
    if (typeof payload.status === 'string' && REFUSED.test(payload.status)) throw new ChallengeError(PROVIDER, 'Easyship refused the tracking page\'s verification');
    throw new SchemaError(PROVIDER, 'Easyship returned no shipment');
  }
  if (payload.easyship_shipment_id !== number) throw new IndeterminateError(PROVIDER, 'Easyship answered for another shipment');
  const checkpoints = payload.checkpoints ?? [];
  if (!Array.isArray(checkpoints) || checkpoints.length > MAX_CHECKPOINTS) throw new SchemaError(PROVIDER, 'Easyship returned invalid scans');
  const scans: { event: CarrierEvent; order: number }[] = [];
  for (const [index, row] of checkpoints.entries()) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Easyship returned an invalid scan');
    const description = clean(row.message, 500);
    if (!description) throw new SchemaError(PROVIDER, 'Easyship returned a scan without its wording');
    const location = clean(row.location, 200).replace(/[\s,]+$/, '');
    const staged = stageOf(description);
    scans.push({ order: typeof row.order_number === 'number' ? row.order_number : -index, event: {
      local_time: scanClock(row.checkpoint_time), description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  // Newest first; Easyship numbers each courier's scans in order, so its number breaks ties.
  scans.sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || right.order - left.order);
  const seen = new Set<string>();
  const events = scans.map(scan => scan.event).filter(event => {
    const key = JSON.stringify([event.local_time, event.description, event.location]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const latest = events[0]!, stage = latest.stage as Stage | undefined;
  const service = clean(payload.courier_service, 120);
  const destination = isRecord(payload.destination_country) ? clean(payload.destination_country.name, 80) : '';
  return { status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: latest.stage_source } : {}),
    last_status_text: latest.description!, last_update: null, last_update_local: latest.local_time!,
    expected_delivery: expectedDay(payload.expected_delivery_date, stage),
    ...(service ? { service_name: service } : {}), ...(destination ? { destination_country_name: destination } : {}),
    ...handoff(payload, number), events };
}

export function parseEasyshipBody(body: string, number: string): CarrierResult {
  if (isEasyshipBlockPage(body)) throw new ChallengeError(PROVIDER, 'Easyship returned browser verification');
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { throw new SchemaError(PROVIDER, 'Easyship returned unreadable tracking JSON'); }
  return parseEasyship(payload, number);
}
