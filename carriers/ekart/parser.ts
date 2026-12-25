import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, CarrierStatus } from '../../core/result/index.js';
import { classifyWording } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { calendarDay, epochMillisTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { ekartScan, ekartWords } from './status.js';

const PROVIDER = 'Ekart';
export function normalizeEkartNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^[A-Z]{4}\d{10}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Ekart requires an ecommerce tracking ID');
  return number;
}

/**
 * Ekart's estimate: an instant, or a day alone when it is the last second of that day in India. Before the day a missed
 * round was put off to, "(Rescheduled to: 2026-11-11)", that day stands.
 */
function estimate(millis: unknown, rescheduled: string | undefined): string | undefined {
  if (typeof millis !== 'number' || millis < 1_000_000_000_000) return rescheduled;
  const india = epochMillisTime(millis + 5.5 * 3600_000)?.iso;
  if (!india || (rescheduled && india.slice(0, 10) < rescheduled)) return rescheduled;
  return /T23:59:/.test(india) ? india.slice(0, 10) : epochMillisTime(millis)?.iso;
}

/** The day the round that ended the history was put off to. */
function rescheduledDay(events: readonly CarrierEvent[]): string | undefined {
  for (const event of events) {
    if (event.stage !== 'failed_attempt') return undefined;
    const [, year, month, day] = /\(Rescheduled to: (\d{4})-(\d{2})-(\d{2})\)/i.exec(event.description ?? '') ?? [];
    if (year) return calendarDay(Number(year), Number(month), Number(day)) ?? undefined;
  }
  return undefined;
}

// "Dispatched to ExampleHub" and "Expected - ExampleHub" come with the town of the hub the parcel is travelling to, not
// where it is.
const TRAVELLING_TO = /^(?:dispatched to|(?:rto)?expected -) \S/i;

// One round's outcome is told twice, "Undelivered. (Rescheduled to: …)" then its reason, an hour or two apart.
const SAME_ROUND_MS = 12 * 3600_000;

/** A failed attempt right after another, with no round between, is that attempt told again: a notice on its stage. */
function readRoundOutcomes(events: readonly CarrierEvent[]): void {
  let previous: CarrierEvent | undefined;
  for (const event of [...events].reverse()) {
    const gap = event.time && previous?.time ? Date.parse(event.time) - Date.parse(previous.time) : 0;
    if (event.stage === 'failed_attempt' && previous?.stage === 'failed_attempt' && gap <= SAME_ROUND_MS) event.stage_source = 'none';
    if (event.stage) previous = event;
  }
}

// "Shipment Created" and "Dispatched to ExampleHub" come within two minutes of each other, in either order.
const SAME_BOOKING_MS = 10 * 60_000;

/** The hub a booking names as it is made, before the pickup from the seller: the parcel is still with the seller. */
function readBookedHubs(events: readonly CarrierEvent[]): void {
  const created = events.find(event => /^shipment created$/i.test(event.description ?? ''))?.time;
  for (const event of [...events].reverse()) {
    if (event.stage === 'registered') continue;
    if (!created || !event.time || !/^dispatched to /i.test(event.description ?? '') || Math.abs(Date.parse(event.time) - Date.parse(created)) > SAME_BOOKING_MS) return;
    event.stage = 'registered';
  }
}

export function parseEkart(payload: unknown, raw: string): CarrierResult {
  const number = normalizeEkartNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER);
  const keys = Object.keys(payload);
  // An empty object is Ekart's answer for a number it does not know: inconclusive, but not an outage.
  if (!keys.length) throw new IndeterminateError(PROVIDER, 'Ekart returned no tracking history', { reason: 'portal_not_found' });
  if (keys.length !== 1 || normalizeTrackingNumber(keys[0]!) !== number || !isRecord(payload[keys[0]!])) {
    throw new SchemaError(PROVIDER, 'Ekart returned a different or ambiguous shipment');
  }
  const shipment = payload[keys[0]!] as Record<string, unknown>;
  if (!Array.isArray(shipment.shipmentTrackingDetails) || shipment.shipmentTrackingDetails.length > 1000) throw new SchemaError(PROVIDER);
  if (!shipment.shipmentTrackingDetails.length) throw new IndeterminateError(PROVIDER, 'Ekart returned no tracking history');
  // The official client uses the last source row as current: its history
  // is oldest first. Keep that evidence even when a scan clock is unresolved.
  const history: unknown[] = shipment.shipmentTrackingDetails;
  let returning = false;
  const events: CarrierEvent[] = history.map(row => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Ekart returned an invalid scan');
    const description = clean(row.statusDetails, 1000);
    if (!description) throw new SchemaError(PROVIDER, 'Ekart returned a scan with no description');
    // The website passes these values to new Date() as epoch milliseconds.
    const time = typeof row.date === 'number' && Number.isSafeInteger(row.date) && row.date >= 1_000_000_000_000
      ? epochMillisTime(row.date)?.iso : undefined;
    const scan = ekartScan(description);
    // An RTO scan puts itself and every later scan on the way back to the seller.
    returning ||= scan.returning;
    const mapped = scan.stage ? { stage: scan.stage, source: 'carrier_map' } : classifyWording(description, 'pending');
    // A delivery on the return leg reaches the seller, not the recipient; a movement there is the return under way.
    const classified = returning && mapped.source !== 'none' ? { stage: returnLegStage(mapped.stage), source: mapped.source } : mapped;
    const location = TRAVELLING_TO.test(description) ? '' : clean(row.city, 200);
    return { description: ekartWords(description), ...(time ? { time } : cleanScalar(row.date, 64) ? { provider_time_text: cleanScalar(row.date, 64) } : {}),
      ...(location ? { location } : {}), ...(classified.source !== 'none' ? { stage: classified.stage, stage_source: classified.source } : {}),
      ...(scan.code ? { provider_code: scan.code } : {}), ...(returning ? { provider_leg: 'return' } : {}) };
  }).reverse();
  const unique = events.filter((row, index) => events.findIndex(other => JSON.stringify(other) === JSON.stringify(row)) === index);
  readRoundOutcomes(unique);
  readBookedHubs(unique);
  const latest = unique[0]!;
  const status: CarrierStatus = latest.stage === 'delivered' ? 'delivered' : latest.stage === 'out_for_delivery' ? 'out_for_delivery'
    : ['returned', 'exception', 'failed_attempt'].includes(latest.stage ?? '') ? 'exception'
      : ['registered', 'pending'].includes(latest.stage ?? '') ? 'pending' : latest.stage ? 'in_transit' : 'unknown';
  // The website shows the estimate until a delivery row exists, whatever follows it. A return or
  // a cancelled pickup ends the outward delivery it estimated.
  const active = !returning && !unique.some(row => row.stage === 'delivered') && !['returned', 'exception'].includes(latest.stage ?? '');
  const eta = active ? estimate(shipment.expectedDeliveryDate, rescheduledDay(unique)) : undefined;
  // The town the parcel goes to, in the page's reply but not on the page.
  const town = clean(shipment.destinationCity, 80);
  return { status, last_status_text: latest.description, last_update: latest.time ?? null, timezone: 'Asia/Kolkata',
    // A round's outcome told again keeps the stage the round's first report gave, and its source.
    ...(latest.stage ? { current_stage: latest.stage, current_stage_source: unique.find(row => row.stage_source !== 'none')?.stage_source } : {}),
    ...(status === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(eta ? { expected_delivery: eta } : {}), ...(/\p{L}/u.test(town) ? { receiver_address: town } : {}), events: unique.slice(0, 100) };
}
