import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, CarrierStatus } from '../../core/result/index.js';
import { epochSecondsTime, zonedTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { xpressbeesStage } from './status.js';

const PROVIDER = 'Xpressbees';
const ZONE = 'Asia/Kolkata';
// "Aug 26, 2026 16:57", on India's clock: the seller feed gives the same scans as instants.
const SITE_CLOCK = 'MMM dd, yyyy HH:mm';
const MAX_ROWS = 1000;
const MAX_EVENTS = 100;
export function normalizeXpressbeesNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^\d{12,16}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Xpressbees requires an AWB number');
  return number;
}

function statusOf(stage: CarrierEvent['stage']): CarrierStatus {
  if (stage === 'delivered' || stage === 'out_for_delivery') return stage;
  if (['returned', 'exception', 'failed_attempt'].includes(stage ?? '')) return 'exception';
  return ['registered', 'pending'].includes(stage ?? '') ? 'pending' : stage ? 'in_transit' : 'unknown';
}

/** "DEL/PC2 - Delhi NCR" as given; a hub named after its town, "Rudrapur - Rudrapur", once. */
function siteLocation(value: unknown): string {
  const place = clean(value, 200);
  const [hub, town, ...rest] = place.split(' - ');
  return town && !rest.length && hub === town ? town : place;
}

/** The day the page promises, "19-05-2026". */
function siteDay(value: unknown): string | undefined {
  const day = zonedTime(value, 'dd-MM-yyyy', ZONE);
  return day?.iso.slice(0, 10);
}

/**
 * The history behind the "view" link of xpressbees.com's tracking page: scans newest first, each
 * with a label, a place and a minute. A number Xpressbees does not know gets the same reply
 * without scans.
 */
export function parseXpressbeesSite(payload: unknown, raw: string): CarrierResult {
  const number = normalizeXpressbeesNumber(raw);
  if (!isRecord(payload) || !Array.isArray(payload.data) || payload.data.length > MAX_ROWS) throw new SchemaError(PROVIDER);
  if (typeof payload.trackingId !== 'string' || normalizeTrackingNumber(payload.trackingId) !== number) throw new SchemaError(PROVIDER, 'Xpressbees returned a different shipment');
  if (!payload.data.length) throw new NotFoundError(PROVIDER);
  const rows = payload.data.map((row: unknown, index) => {
    const description = isRecord(row) ? clean(row.label, 1000) : '';
    const time = isRecord(row) ? zonedTime(row.shipmentDate, SITE_CLOCK, ZONE, { locale: 'en-US' }) : null;
    if (!isRecord(row) || !description || !time) throw new SchemaError(PROVIDER, 'Xpressbees returned a scan without a label or a clock');
    const stage = xpressbeesStage(description);
    const location = siteLocation(row.location);
    const event: CarrierEvent = { description, ...(stage ? { stage, stage_source: 'carrier_map' } : {}), time: time.iso,
      ...(location ? { location } : {}), ...(/^(?:rto|return)/i.test(description) ? { provider_leg: 'return' } : {}) };
    return { event, at: time.timestamp, index };
  });
  // Newest first; equal clocks keep the page's order.
  rows.sort((left, right) => right.at - left.at || left.index - right.index);
  const events = rows.map(({ event }) => event)
    .filter((row, index, all) => all.findIndex(other => JSON.stringify(other) === JSON.stringify(row)) === index);
  const latest = events[0]!;
  const day = !['delivered', 'returned'].includes(latest.stage ?? '') && latest.provider_leg !== 'return'
    ? siteDay(payload.EDD ?? payload.edd) : undefined;
  return { status: statusOf(latest.stage), last_status_text: latest.description!, last_update: latest.time!, timezone: ZONE,
    ...(latest.stage ? { current_stage: latest.stage, current_stage_source: latest.stage_source } : {}),
    ...(latest.stage === 'delivered' ? { delivered_at: latest.time! } : {}),
    ...(day ? { expected_delivery: day } : {}), events: events.slice(0, MAX_EVENTS) };
}

/** The reply of the seller platform's tracking feed. */
export function parseXpressbees(payload: unknown, raw: string): CarrierResult {
  const number = normalizeXpressbeesNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER);
  // This seller-platform feed does not index every consumer AWB. Its generic
  // invalid-AWB answer therefore cannot establish absence from Xpressbees.
  if (payload.status === false) throw new IndeterminateError(PROVIDER, 'Xpressbees seller tracking returned no history');
  if (payload.status !== true || !isRecord(payload.data)) throw new SchemaError(PROVIDER);
  const data = payload.data;
  if (!isRecord(data.shipment) || !isRecord(data.courier_info) || !Array.isArray(data.tracking) || data.tracking.length > MAX_ROWS) throw new SchemaError(PROVIDER);
  if (typeof data.shipment.awb_number !== 'string' || normalizeTrackingNumber(data.shipment.awb_number) !== number) throw new SchemaError(PROVIDER, 'Xpressbees returned a different shipment');
  if (clean(data.courier_info.display_name).toLowerCase() !== 'xpressbees') throw new IndeterminateError(PROVIDER, 'The seller platform returned another carrier');
  if (!data.tracking.length) throw new IndeterminateError(PROVIDER, 'Xpressbees returned no tracking history');
  const events: CarrierEvent[] = data.tracking.map(row => {
    if (!isRecord(row) || typeof row.awb_number !== 'string' || normalizeTrackingNumber(row.awb_number) !== number) throw new SchemaError(PROVIDER, 'Xpressbees returned mixed or incomplete history');
    const description = clean(row.status, 1000) || clean(row.activity, 1000);
    if (!description) throw new SchemaError(PROVIDER, 'Xpressbees returned an empty scan');
    // Exact scan wording refines broad categories such as rto in transit.
    const categoryStage = xpressbeesStage(clean(row.ship_status, 100));
    const wordingStage = xpressbeesStage(description);
    const stage = categoryStage === 'returned' && wordingStage === 'delivered' ? 'returned' : wordingStage ?? categoryStage;
    const time = typeof row.event_time === 'number' && Number.isSafeInteger(row.event_time) && row.event_time >= 1_000_000_000 && row.event_time < 10_000_000_000
      ? epochSecondsTime(row.event_time)?.iso : undefined;
    const location = clean(row.location, 200), code = clean(row.status_code, 100);
    const returning = /^(?:rto|return)/i.test(clean(row.ship_status)) || /^(?:rto|return)/i.test(description);
    return { description, ...(stage ? { stage, stage_source: 'carrier_map' } : {}), ...(time ? { time } : cleanScalar(row.event_time, 64) ? { provider_time_text: cleanScalar(row.event_time, 64) } : {}),
      ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}), ...(returning ? { provider_leg: 'return' } : {}) };
  });
  events.sort((a, b) => a.time && b.time ? Date.parse(b.time) - Date.parse(a.time) : 0);
  const unique = events.filter((row, index) => events.findIndex(other => JSON.stringify(other) === JSON.stringify(row)) === index);
  const latest = unique[0]!;
  // The feed's summary can remain "rto" after a terminal return scan. The
  // newest actual scan establishes the current milestone.
  const status = statusOf(latest.stage);
  const eta = typeof data.shipment.pdd === 'number' && data.shipment.pdd >= 1_000_000_000 && data.shipment.pdd < 10_000_000_000 ? epochSecondsTime(data.shipment.pdd)?.iso : undefined;
  return { status, last_status_text: latest.description, last_update: latest.time ?? null, timezone: ZONE,
    ...(latest.stage ? { current_stage: latest.stage, current_stage_source: latest.stage_source } : {}),
    ...(status === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(eta ? { expected_delivery: eta } : {}), events: unique.slice(0, MAX_EVENTS) };
}
