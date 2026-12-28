import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { lastMovement } from '../../core/result/pickup.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { trackingPlace } from '../../places/trackingLocation.js';
import { eltaRelayClock, eltaRelayedRow } from './clock.js';
import { eltaStage, isEltaNotice } from './status.js';

export const PROVIDER = 'ELTA';
// A reply carries a hundred scan slots, most of them empty: about 8 kB.
export const ELTA_MAX_BYTES = 256_000;

const MAX_SLOTS = 500;
const MAX_EVENTS = 100;
// The tracker's answer for an item without history, in English and in Greek.
const NO_HISTORY = new Set(['No Tracking History', 'Ιστορικό Μη Διαθέσιμο']);
const DAY = /^\d{8}$/;
const TIME = /^\d{4}$/;

/**
 * ELTA's tracker asks for an S10 item code, and says some items from Germany
 * carry a twelve-digit code instead. ELTA Courier vouchers use the S10 layout.
 */
export function normalizeEltaNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (/^\d{12}$/.test(number) || isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'ELTA tracks S10 item codes and the twelve-digit codes of some items from Germany');
}

const flagOf = (value: unknown) => typeof value === 'number' ? value
  : typeof value === 'string' && /^\d{1,3}$/.test(value.trim()) ? Number(value) : Number.NaN;

/** The scan's date and time ("20260304", "0915") as a wall clock. They carry no offset. */
function wallClock(day: string, time: string): string | null {
  if (!DAY.test(day) || !TIME.test(time)) return null;
  // UTC only checks the calendar fields. No offset is assigned.
  const parsed = DateTime.fromFormat(`${day}${time}`, 'yyyyMMddHHmm', { zone: 'UTC' });
  return parsed.isValid ? parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") : null;
}

/**
 * The tracker's reply for one item code: its scans, newest first. The reply
 * names the code it answers for; an item without history comes back with a
 * notice instead of scans, and one ELTA lists before its first scan with empty
 * slots alone (`listed`). `readAt` bounds the rows dated on the postal union's
 * clock (clock.ts).
 */
export function parseElta(payload: unknown, rawNumber: string, readAt = Date.now()): CarrierResult {
  const number = normalizeEltaNumber(rawNumber);
  if (!Array.isArray(payload) || payload.length !== 1 || !isRecord(payload[0])) {
    throw new SchemaError(PROVIDER, 'ELTA did not return one item');
  }
  const item = payload[0];
  if (typeof item.code !== 'string' || item.code.trim().toUpperCase() !== number) {
    throw new SchemaError(PROVIDER, 'ELTA answered for a different item');
  }
  const response = item.response;
  if (!isRecord(response)) throw new SchemaError(PROVIDER, 'ELTA returned an item without a response');
  const flag = flagOf(response.out_flag);
  // Flag 4 shows the notice in out_title. Only the tracker's "no history"
  // wording is a missing item; another notice says nothing about it.
  if (flag === 4) {
    if (NO_HISTORY.has(clean(response.out_title, 100))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'ELTA returned a notice instead of the item history');
  }
  if (flag !== 0) throw new IndeterminateError(PROVIDER, 'ELTA did not return the item history');
  const slots = response.out_status;
  const count = flagOf(response.out_counter);
  if (!Array.isArray(slots) || slots.length > MAX_SLOTS || !Number.isInteger(count) || count < 0 || count > slots.length) {
    throw new SchemaError(PROVIDER, 'ELTA returned an invalid item history');
  }

  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  slots.slice(0, count).forEach((slot) => {
    if (!isRecord(slot)) throw new SchemaError(PROVIDER, 'ELTA returned an invalid scan');
    const day = clean(slot.out_date, 16);
    // The tracker skips a slot without a date.
    if (!day) return;
    const time = wallClock(day, clean(slot.out_time, 16));
    const description = clean(slot.out_status_name, 300);
    if (!time || !description) throw new SchemaError(PROVIDER, 'ELTA returned a scan without a clock or wording');
    const station = clean(slot.out_station, 160);
    const event: CarrierEvent = { local_time: time, description, ...(station ? { location: station } : {}) };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return;
    seen.add(identity);
    events.push(relayDated(event, readAt, true));
  });
  if (!events.length) throw new NoHistoryError(PROVIDER, 'ELTA lists the item without a scan', { reason: 'listed' });
  return eltaResult(events);
}

/** A row from the postal union's network dated on its clock; ELTA's own rows keep their wall clock for Athens. */
function relayDated(event: CarrierEvent, readAt: number, placeless: boolean): CarrierEvent {
  const clock = eltaRelayedRow(event.description!, event.location, placeless) ? eltaRelayClock(event.local_time!, readAt) : null;
  return clock ? { ...event, ...clock } : event;
}

/** The country an item for abroad reached: the destination post's first receipt can name it alone as its station. */
function destinationCountry(events: readonly CarrierEvent[]): string | null {
  for (const event of [...events].reverse()) {
    if (event.description !== 'Arrival in destination country' || !event.location) continue;
    const { country, place } = trackingPlace(event.location);
    if (country && !place) return country;
  }
  return null;
}

/** Scans newest first, staged, with the item's stage, destination country and pickup point. */
function eltaResult(events: CarrierEvent[]): CarrierResult {
  // Newest first, as the trackers list them; equal clocks keep their order.
  if (listsNewestFirst(events) === false) events.reverse();
  events.sort((left, right) => right.local_time! > left.local_time! ? 1 : right.local_time! < left.local_time! ? -1 : 0);

  // Oldest first: a notice keeps the stage of the scan before it.
  let previous: Stage | undefined;
  for (const event of [...events].reverse()) {
    if (isEltaNotice(event.description!)) {
      if (previous) Object.assign(event, { stage: previous, stage_source: 'none' });
      continue;
    }
    const classified = eltaStage(event.description!);
    if (classified) Object.assign(event, { stage: classified.stage, stage_source: classified.source });
    previous = classified?.stage;
  }

  const decider = events.find(event => !isEltaNotice(event.description!)) ?? events[0]!;
  const stage = decider.stage as Stage | undefined;
  // The station an item waits at is its pickup point. A delivered item was
  // collected there when it waited there last before the delivery.
  const deciderIndex = events.indexOf(decider);
  const waiting = stage === 'ready_for_pickup' ? decider
    : stage === 'delivered' && lastMovement(events.slice(deciderIndex + 1)) === 'ready_for_pickup'
      ? events.slice(deciderIndex + 1).find(event => event.stage === 'ready_for_pickup' && !isEltaNotice(event.description!))
      : undefined;
  const point = waiting?.location ?? '';
  const destination = destinationCountry(events);

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: decider.stage_source } : {}),
    last_status_text: decider.description!,
    last_update: events[0]!.time ?? null,
    last_update_local: events[0]!.local_time!,
    expected_delivery: null,
    ...(point ? { pickup_point: point } : {}),
    ...(destination ? { destination_country: destination } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

// ELTA Courier's tracker answers each voucher it was asked with a status: 1 with its scans, 2 with a notice,
// another with "wrong number", which its page shows as no entry for the number.
const COURIER_DAY = /^(\d{2})-(\d{2})-(\d{4})$/;
const COURIER_TIME = /^\d{2}:\d{2}$/;

/** ELTA Courier's date ("02-12-2026") and time ("13:42") as a wall clock. They carry no offset. */
function courierClock(day: string, time: string): string | null {
  const match = COURIER_DAY.exec(day);
  if (!match || !COURIER_TIME.test(time)) return null;
  return wallClock(`${match[3]}${match[2]}${match[1]}`, time.replace(':', ''));
}

/**
 * ELTA Courier's reply for one voucher, the tracker that has a courier parcel's first scans before
 * ELTA's own tracker has any. The reply names the voucher it answers for.
 */
export function parseEltaCourier(payload: unknown, rawNumber: string, readAt = Date.now()): CarrierResult {
  const number = normalizeEltaNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'ELTA Courier returned an invalid reply');
  const status = flagOf(payload.status);
  // -1 carries a message the page shows instead of any voucher.
  if (status === -1) throw new IndeterminateError(PROVIDER, 'ELTA Courier returned a notice instead of the voucher');
  if (status !== 1 || !isRecord(payload.result)) throw new SchemaError(PROVIDER, 'ELTA Courier returned an invalid reply');
  const entries = Object.entries(payload.result);
  if (entries.length !== 1 || entries[0]![0].trim().toUpperCase() !== number || !isRecord(entries[0]![1])) {
    throw new SchemaError(PROVIDER, 'ELTA Courier answered for a different voucher');
  }
  const item = entries[0]![1];
  const flag = flagOf(item.status);
  if (flag === 2) throw new IndeterminateError(PROVIDER, 'ELTA Courier returned a notice instead of the voucher history');
  if (flag !== 1) {
    if (clean(item.result, 100).toLowerCase() === 'wrong number') throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'ELTA Courier did not return the voucher history');
  }
  const rows = item.result;
  if (!Array.isArray(rows) || rows.length > MAX_SLOTS) throw new SchemaError(PROVIDER, 'ELTA Courier returned an invalid voucher history');
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'ELTA Courier returned an invalid scan');
    const time = courierClock(clean(row.date, 16), clean(row.time, 16));
    const description = clean(row.status, 300);
    if (!time || !description) throw new SchemaError(PROVIDER, 'ELTA Courier returned a scan without a clock or wording');
    const place = clean(row.place, 160);
    const event: CarrierEvent = { local_time: time, description, ...(place ? { location: place } : {}) };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    events.push(relayDated(event, readAt, false));
  }
  if (!events.length) throw new IndeterminateError(PROVIDER, 'ELTA Courier returned no scans');
  return eltaResult(events);
}
