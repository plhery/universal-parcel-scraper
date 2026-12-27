import { DateTime } from 'luxon';
import { returnedTrackingNumber } from '../../core/detection/returned.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay, lastMovement } from '../../core/result/pickup.js';
import { dayStands, isDayAhead, openSlot, windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { cdekOfficeHours } from './hours.js';
import { cdekStage } from './status.js';

export const PROVIDER = 'CDEK';
// An order's reply, with its offices and their opening hours, is about ten kilobytes.
export const CDEK_MAX_BYTES = 512_000;

const MAX_MILESTONES = 50;
const MAX_ROWS = 500;
const MAX_EVENTS = 200;
const CODE = /^[A-Z][A-Z0-9_]{0,59}$/;
// The order numbers CDEK issues.
const ORDER = /^\d{10,11}$/;
const ISSUED = /^\d{5,20}$/;

/** The service's own answers when it has no order to show. */
export const CDEK_ERRORS = {
  notFound: 'tracing.cant_determine_order',
  limit: 'tracing.tracking_limit_exceeded',
  later: 'tracing.universal_tracking.try_again_later',
  short: 'tracing.local_validation_5_symbols',
  long: 'tracing.local_validation_40_symbols',
} as const;

/**
 * CDEK's tracker takes 5 to 40 letters and digits, as its app checks them: its
 * own order numbers, and other numbers it links to an order, such as the
 * international postal number of a parcel from abroad.
 */
export function normalizeCdekNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (/^[A-Z0-9]{5,40}$/.test(number)) return number;
  throw new InvalidInputError(PROVIDER, 'CDEK tracks numbers of 5 to 40 letters and digits');
}

/** The code of the service's error reply, `{"code": "tracing.…", "message": "…"}`. */
export function cdekErrorCode(payload: unknown): string {
  return isRecord(payload) ? clean(payload.code, 100) : '';
}

/** A scan, and its city's clock when the reply gives it: the minutes it is ahead of UTC and the name of its zone. */
interface Scan { readonly event: CarrierEvent; readonly at: number; readonly index: number; offset?: number; zone?: string }

function scanOf(code: string, wording: unknown, clock: unknown, place: string, index: number): Scan | null {
  if (!CODE.test(code)) throw new SchemaError(PROVIDER, 'CDEK returned an invalid status code');
  const at = explicitOffsetTime(clock);
  if (!at) return null;
  const stage = cdekStage(code);
  return {
    at: at.timestamp,
    index,
    event: { time: at.iso, description: clean(wording, 300) || code, provider_code: code, ...(place ? { location: place } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) },
  };
}

/** Whether an order's scans, newest first, have it waiting at an office or collected there. */
export function cdekCollected(events: readonly CarrierEvent[]): boolean {
  return ['ready_for_pickup', 'delivered'].includes(events[0]?.stage ?? '') && lastMovement(events) === 'ready_for_pickup';
}

// The stages at which a delivery, or the arrival at the office, is still ahead.
const AHEAD: ReadonlySet<Stage | undefined> = new Set<Stage | undefined>(['registered', 'accepted', 'in_transit', 'customs', 'out_for_delivery', 'failed_attempt']);

type DayOf = (event: CarrierEvent) => string | null | undefined;

/** Whether the reply's day still stands for an order that is on its way, by its scans, newest first. */
function stands(events: readonly CarrierEvent[], day: string, dayOf: DayOf): boolean {
  return AHEAD.has(events[0]?.stage as Stage | undefined) && dayStands(day, events, dayOf);
}

/** The day an order's tariff has it delivered by, a day or its midnight, while the order is on its way. */
export function cdekTariffDay(events: readonly CarrierEvent[], day: unknown, dayOf: DayOf): string | null {
  const expected = typeof day === 'string' ? windowEstimate(day.slice(0, 10), null).expected_delivery : null;
  return expected && stands(events, expected, dayOf) ? expected : null;
}

/** The minutes a clock is ahead of UTC, as the reply writes them: 180, or "+03:00" in a scan's city. */
function offsetMinutes(value: unknown): number | undefined {
  const match = typeof value === 'string' ? /^([+-])(\d{2}):(\d{2})$/.exec(value) : null;
  const minutes = match ? Number(`${match[1]}1`) * (Number(match[2]) * 60 + Number(match[3])) : value;
  return typeof minutes === 'number' && Math.abs(minutes) <= 14 * 60 ? minutes : undefined;
}

/**
 * The delivery ahead: the slot agreed with the recipient for the courier, in the recipient's own clock, or its day alone
 * once its hours have passed, else the tariff's day. The clock is the recipient's office's, which an order a courier
 * brings has none of: then the newest scan's city's, and Moscow's without either.
 */
function estimateOf(scans: readonly Scan[], data: JsonObject): WindowEstimate {
  const offset = (isRecord(data.receiverOffice) ? offsetMinutes(data.receiverOffice.timezone) : undefined)
    ?? scans.find((scan) => scan.offset !== undefined)?.offset ?? 180;
  const wall = (time: string) => DateTime.fromISO(time).toUTC(offset).toFormat('yyyy-MM-dd HH:mm');
  const events = scans.map(({ event }) => event);
  const dayOf: DayOf = ({ time }) => (time ? wall(time) : null);
  // The agreed day is written 05.06.2026.
  const day = clean(data.agreedCourierDate, 10).replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, '$3-$2-$1');
  const slot = windowEstimate(`${day} ${clean(data.agreedCourierStartTime, 8)}`.trim(), `${day} ${clean(data.agreedCourierEndTime, 8)}`.trim());
  const tariff = cdekTariffDay(events, data.tariffDateEnd, dayOf);
  if (!slot.expected_delivery || !stands(events, day, dayOf)) return { expected_delivery: tariff };
  // An agreed day that passed gives way to a tariff's day still ahead.
  if (tariff && !isDayAhead(day, events, dayOf) && isDayAhead(tariff, events, dayOf)) return { expected_delivery: tariff };
  return { expected_delivery: openSlot(slot.expected_delivery, wall(events[0]!.time!)) };
}

/**
 * The last day an office keeps the order: the reply gives the instant that day ends there, and the office's offset in
 * minutes, or the day as a midnight.
 */
function storageEnd(data: JsonObject): string | null {
  const end = explicitOffsetTime(data.storageDateEnd);
  const offset = isRecord(data.receiverOffice) ? offsetMinutes(data.receiverOffice.timezone) : undefined;
  if (!end || end.timestamp % 86_400_000 === 0) return clean(data.storageDateEnd, 40);
  return offset !== undefined ? DateTime.fromMillis(end.timestamp).toUTC(offset).toISODate() : null;
}

/**
 * An undelivered order that CDEK sends back: beside "Не вручён" the reply then has the note "Оформлен возврат заказа
 * отправителю <the return's own order number>". Without that note the milestone doesn't say where the order went.
 */
export function cdekReturn(stage: Stage | undefined, notes: unknown): Pick<CarrierResult, 'return_state'> {
  return stage === 'exception' && Array.isArray(notes) && notes.some((note) => isRecord(note) && note.code === 'RETURN_ORDER_CREATED')
    ? { return_state: 'under_way' } : {};
}

/**
 * The tracking service's reply for one order: its number and its milestones
 * in order, each with a code, Russian wording and a UTC clock, and the scans
 * within each milestone grouped by the city they happened in. Milestones the
 * order has not reached yet are listed too, marked as future, and are left
 * out. A milestone without scans, such as the delivery, is an event of its
 * own. The recipient's initials and address, the office the order waits at or
 * was collected from, its opening hours while the order waits, the pickup code
 * when the reply gives one, and the slot agreed for the courier or the tariff's
 * delivery day are read.
 * The sender's address and office, the offices' phones and the milestones'
 * comments are not.
 */
export function parseCdek(payload: unknown, raw: string, readAt = new Date()): CarrierResult {
  const number = normalizeCdekNumber(raw);
  if (!isRecord(payload) || typeof payload.type !== 'string') throw new SchemaError(PROVIDER, 'CDEK returned an unexpected reply');
  // Another service's number, which the app shows on that service's own tracking.
  if (payload.type !== 'CDEK') throw new IndeterminateError(PROVIDER, 'CDEK answered with tracking from another service');
  const data = payload.data;
  if (!isRecord(data)) throw new SchemaError(PROVIDER, 'CDEK did not return an order');
  const order = returnedTrackingNumber(data.orderNumber);
  const outer = payload.orderNumber === undefined ? order : returnedTrackingNumber(payload.orderNumber);
  if (!ISSUED.test(order) || outer !== order) throw new SchemaError(PROVIDER, 'CDEK returned an order without its number');
  // CDEK finds an order by a number it links to it and answers with the order's own number.
  if (order !== number && ORDER.test(number)) throw new SchemaError(PROVIDER, 'CDEK answered for a different order');

  const milestones = data.trackingDetails;
  if (!Array.isArray(milestones) || milestones.length > MAX_MILESTONES) throw new SchemaError(PROVIDER, 'CDEK returned an invalid order history');
  const scans: Scan[] = [];
  const seen = new Set<string>();
  let rows = 0;
  const keep = (scan: Scan | null) => {
    if (!scan) return;
    const identity = JSON.stringify(scan.event);
    if (seen.has(identity)) return;
    seen.add(identity);
    scans.push(scan);
  };
  for (const milestone of milestones) {
    if (!isRecord(milestone)) throw new SchemaError(PROVIDER, 'CDEK returned an invalid milestone');
    if (milestone.future === true) continue;
    const code = clean(milestone.code, 60);
    const cities = milestone.statuses ?? [];
    if (!Array.isArray(cities)) throw new SchemaError(PROVIDER, 'CDEK returned an invalid milestone');
    let inside = 0;
    for (const city of cities) {
      if (!isRecord(city) || !Array.isArray(city.cityChangelist)) throw new SchemaError(PROVIDER, 'CDEK returned an invalid city in its history');
      // The city's name; a scan before the order reached CDEK has none.
      const place = isRecord(city.city) ? clean(city.city.name, 120) : '';
      const offset = isRecord(city.city) ? offsetMinutes(city.city.timezoneOffset) : undefined;
      const zone = isRecord(city.city) ? clean(city.city.timezone, 60) : '';
      for (const row of city.cityChangelist) {
        if (!isRecord(row) || ++rows > MAX_ROWS) throw new SchemaError(PROVIDER, 'CDEK returned an invalid scan');
        const scan = scanOf(clean(row.code, 60), row.name, row.timestamp, place, rows);
        if (!scan) throw new SchemaError(PROVIDER, 'CDEK returned a scan without its clock');
        keep(offset === undefined ? scan : { ...scan, offset, ...(zone ? { zone } : {}) });
        inside += 1;
      }
    }
    // A milestone without scans is the event itself.
    if (!inside) keep(scanOf(code, milestone.name, milestone.timestamp, '', ++rows));
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  // Newest first; the reply lists them oldest first, so equal clocks keep its order, reversed.
  scans.sort((left, right) => right.at - left.at || right.index - left.index);
  const events = scans.map(scan => scan.event);
  const newest = events[0]!;
  const stage = newest.stage as Stage | undefined;
  const receiver = clean(data.receiverInitials, 120);
  const address = clean(data.receiverAddress, 300);
  // The code hands the order over: a collected or ended order has none left.
  const code = stage === 'delivered' || stage === 'exception' ? '' : clean(data.pickupCode, 40);
  const receiving = isRecord(data.receiverOffice) ? data.receiverOffice : {};
  const country = countryCode(receiving.countryIsoCode);
  const office = cdekCollected(events) ? receiving : {};
  const point = [clean(office.name, 160), [clean(office.city, 120), clean(office.address, 240)].filter(Boolean).join(', ')]
    .filter(Boolean).join('\n');
  // The office is named with its city, whose scans name the zone, and with the minutes that zone is ahead of UTC.
  const zone = scans.find((scan) => scan.zone && scan.event.location === clean(office.city, 120) && scan.offset === offsetMinutes(office.timezone))?.zone;
  const hours = point && stage === 'ready_for_pickup' ? cdekOfficeHours(office, zone, readAt) : null;

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    ...estimateOf(scans, data),
    ...(stage === 'delivered' ? { delivered_at: newest.time! } : {}),
    ...(order !== number ? { canonical_tracking_number: order } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...collectByDay(stage, storageEnd(data)),
    ...(code ? { pickup_code: code } : {}),
    ...cdekReturn(stage, data.notes),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
