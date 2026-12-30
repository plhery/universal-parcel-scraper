import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { roundCourierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { uspsRoundDelivery } from '../../core/result/round.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { standingReturn } from '../../core/status/returnLeg.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { readAgentAfterRelease } from '../four-px/customs.js';
import { hualeiLeftAt } from '../gzyl/usps-rows.js';
import { bestfulfillEnglish, bestfulfillStage } from './status.js';

export const PROVIDER = 'BestFulfill Packet';
export const CARRIER = 'bestfulfill';
// A reply is a few kilobytes.
export const BESTFULFILL_MAX_BYTES = 256 * 1024;

const NUMBER = /^BEST\d{14}$/;
const MAX_EVENTS = 300;
// An instant with its offset, as every scan states it.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
// The ZIP code a United States facility's place ends with.
const ZIP = /\s+(\d{5}(?:-\d{4})?)$/;
// A partner's site in China, with the parcel's destination where its own country belongs, before the flight.
const CHINESE_SITE = /^(HZ), (?!CN$)[A-Z]{2}$/;
// The line's own name in the place of its warehouse.
const OWN_NAME = /^bestfulfill$/i;
// The scan that names the delivery carrier's number: "Last Mile Tracking Number: 9200…".
const LAST_MILE = /^last mile tracking number:\s*([A-Z0-9]{8,40})$/i;

/** A BestFulfill Packet number: BEST and fourteen digits. */
export function normalizeBestfulfillNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'BestFulfill Packet numbers are BEST and fourteen digits');
  return number;
}

const text = (value: unknown, max: number): string => (typeof value === 'string' && value.length <= max * 4 ? clean(value, max) : '');

/** A scan the service lists without words, as it does some of its partners' hand-offs: nothing to show. */
const wordless = (value: unknown): boolean => isRecord(value) && typeof value.content === 'string' && !value.content.trim();

/** One scan: its instant as stated, its wording, its place with a ZIP code as a part of its own, and its 17TRACK-style sub-status. */
function scanOf(value: unknown): CarrierEvent {
  if (!isRecord(value)) throw new SchemaError(PROVIDER, 'BestFulfill Packet returned an invalid scan');
  const time = typeof value.time === 'string' ? value.time.trim() : '';
  const description = text(value.content, 300);
  const code = text(value.status, 64);
  if (!INSTANT.test(time) || !explicitOffsetTime(time) || !description || (code && !/^[A-Za-z]+(?:_[A-Za-z]+)?$/.test(code))) {
    throw new SchemaError(PROVIDER, 'BestFulfill Packet returned an invalid scan');
  }
  const place = text(value.location, 120).replace(ZIP, ', $1').replace(CHINESE_SITE, '$1');
  const location = OWN_NAME.test(place) ? '' : place;
  const stage = bestfulfillStage(code || null, description);
  return { time, description: bestfulfillEnglish(description) ?? description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
    ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) };
}

/**
 * Reads the scans after a return to the sender as that return, in place, of a list newest first. 4PX hands a parcel
 * that did not go abroad back to its client in China, and the courier that carries it there adds its own scans, its
 * collection and its delivery included, without a sub-status. A scan with one, or one the map lists, sends the parcel out again.
 */
function readCourierBack(events: readonly CarrierEvent[]): void {
  const back = standingReturn(events, (scan) => scan.provider_code === 'Returned' && scan.stage === 'returned',
    (scan) => Boolean(scan.provider_code) || scan.stage_source === 'carrier_map');
  for (const scan of events.slice(0, Math.max(back, 0))) Object.assign(scan, { stage: 'returned', stage_source: 'carrier_map' });
}

/**
 * The delivery the round the parcel is on promises, from the newest scan of the
 * newest run out for delivery that relays a USPS round, on its scan's day at the
 * offset it states.
 */
function roundDelivery(events: readonly CarrierEvent[]): string | null {
  for (const event of events) {
    if (event.stage && event.stage !== 'out_for_delivery') return null;
    const round = uspsRoundDelivery(event.description ?? '', event.time!.slice(0, 10));
    if (round) return round;
  }
  return null;
}

/**
 * The open tracking service's answer, `GET /openapi/v1/external/tracking?number=`:
 * the number, the origin and destination countries, a summary status and the
 * scans, oldest first, each with an instant and its offset, a place, a
 * wording, which can be empty, and a 17TRACK-style sub-status. The number must be the one asked.
 * The summary status is not read; the scans decide. While the parcel is out
 * for delivery, a relayed USPS round gives the estimate.
 */
export function parseBestfulfill(payload: unknown, raw: string): CarrierResult {
  const number = normalizeBestfulfillNumber(raw);
  if (!isRecord(payload) || !Array.isArray(payload.events) || payload.events.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, 'BestFulfill Packet returned an invalid reply');
  }
  const shown = typeof payload.number === 'string' && payload.number.length <= 64 ? normalizeTrackingNumber(payload.number) : '';
  if (!shown) throw new SchemaError(PROVIDER, 'BestFulfill Packet returned a reply without the number asked');
  if (shown !== number) throw new IndeterminateError(PROVIDER, 'BestFulfill Packet answered for another number');
  // The later source milestone comes first when two scans share an instant.
  const events = payload.events.filter((scan) => !wordless(scan)).map(scanOf).map((event, index) => ({ event, index }))
    .sort((a, b) => Date.parse(b.event.time!) - Date.parse(a.event.time!) || b.index - a.index).map(({ event }) => event);
  readCourierBack(events);
  readAgentAfterRelease(events);
  const newest = events[0];
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  const destination = text(payload.destCountry, 2).toUpperCase();
  const local = typeof payload.localNumber === 'string' && payload.localNumber.length <= 64
    ? normalizeTrackingNumber(payload.localNumber) : '';
  const named = events.map((event) => LAST_MILE.exec(event.description!)?.[1]).find(Boolean);
  const partner = /^[A-Z0-9]{8,40}$/.test(local) ? local : named?.toUpperCase();
  if (!newest) throw new NoHistoryError(PROVIDER, 'BestFulfill Packet has no scans for the shipment yet', {
    reason: 'listed', ...(partner && partner !== number ? { deliveryTrackingNumber: partner } : {}),
  });
  // Where the last-mile carrier left the parcel, as a scan copied from USPS, GOFO or SpeedX says it.
  const leftAt = stage === 'delivered' ? hualeiLeftAt(current!.description) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: stage === 'out_for_delivery' ? roundDelivery(events) : null,
    ...(stage === 'delivered' ? { delivered_at: current!.time! } : {}),
    ...(leftAt ? { delivery_note: leftAt } : {}),
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    ...(partner && partner !== number ? { delivery_tracking_number: partner } : {}),
    ...roundCourierFields(events),
    events,
  };
}
