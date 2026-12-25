import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { sinceLastMove } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { evropatStage } from './status.js';

export const PROVIDER = 'Evropat';
// A long history is a few kilobytes.
export const EVROPAT_MAX_BYTES = 256 * 1024;
// Evropat's own scans, read in Sofia time.
const ZONE = 'Europe/Sofia';
// The tracking page sends eight to fourteen digits and refuses anything else.
const NUMBER = /^\d{8,14}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** An Evropat waybill as the tracking page sends it: its digits only. */
export function normalizeEvropatNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Evropat waybills are eight to fourteen digits');
  return number;
}

/** A Sofia wall clock as an instant, or kept as local time in the hour a clock change skips or repeats. */
function scanClock(value: unknown): { wall: string; clock: Pick<CarrierEvent, 'time'> | { local_time: string } } {
  const text = typeof value === 'string' ? value.trim() : '';
  const match = CLOCK.exec(text);
  const parsed = match ? zonedTime(text, 'yyyy-MM-dd HH:mm:ss', ZONE) : null;
  if (!match || !parsed) throw new SchemaError(PROVIDER, 'Evropat returned an invalid step time');
  const wall = `${match[1]}T${match[2]}`;
  const unique = DateTime.fromISO(wall, { zone: ZONE }).getPossibleOffsets().length === 1;
  return { wall, clock: parsed.iso.startsWith(wall) && unique ? { time: parsed.iso } : { local_time: wall } };
}

/**
 * The office a step names in its additional information. Steps with a courier
 * or the delivery name a person instead (the courier, whoever signed), so they
 * give no place.
 */
function office(state: string, information: string): string {
  const place = (pattern: RegExp) => clean(pattern.exec(information)?.[1], 80);
  switch (state) {
    case 'приета в офис': return place(/^Пр[иi][еe]мане в склад - (.+)$/i);
    case 'натоварена от офис': return place(/^(.+?) -> /);
    case 'разтоварена в офис': return place(/ -> (.+)$/);
    case 'групирана':
    case 'разгрупирана': return place(/^Офис - (.+)$/i);
    default: return '';
  }
}

// A round's information, "No 3003 - <courier>", its number the courier's own in the firm.
const COURIER = /^No \d{1,6} - (.+)$/i;
// A delivery's, "03.03.2026 13:47 <who took it>  Забележка: <note>", the note not always there.
const TAKEN = /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}(?:\s+(?!\s|Забележка:)(.+?))?(?:\s+Забележка:\s*(.*))?$/isu;
const worded = (value: unknown, max: number): string => {
  const text = clean(value, max);
  return /\p{L}/u.test(text) ? text : '';
};

function step(row: unknown, number: string): { wall: string; event: CarrierEvent; information: string } {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Evropat returned an invalid step');
  if (typeof row.barcode !== 'string' || normalizeTrackingNumber(row.barcode) !== number) {
    throw new IndeterminateError(PROVIDER, 'Evropat answered for another waybill');
  }
  const name = clean(row.stateName, 120);
  if (!name) throw new SchemaError(PROVIDER, 'Evropat returned a step without its state');
  const information = typeof row.additionalInformation === 'string' ? row.additionalInformation.trim() : '';
  const location = office(name.toLocaleLowerCase('bg'), information);
  const stage = evropatStage(name);
  const { wall, clock } = scanClock(row.dateAndTime);
  return { wall, information, event: {
    ...clock,
    description: name,
    ...(location ? { location } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
  } };
}

/**
 * The reply of the tracking page's lookup, `POST /wp-json/evropat/v1/track` on
 * evropat.bg: `{ ok: true, statuses }`, the waybill's steps oldest first. Each
 * step names the waybill, its state, its Sofia clock and, for some states, the
 * office, the courier or whoever signed.
 */
export function parseEvropat(payload: unknown, raw: string): CarrierResult {
  const number = normalizeEvropatNumber(raw);
  if (!isRecord(payload) || payload.ok !== true || !Array.isArray(payload.statuses)) {
    throw new SchemaError(PROVIDER, 'Evropat returned a reply that is not a waybill');
  }
  if (payload.statuses.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Evropat returned an oversized history');
  // The page reports a waybill without steps as having no information yet.
  if (!payload.statuses.length) throw new NoHistoryError(PROVIDER, 'Evropat has no steps for the waybill yet');
  // Newest first; steps at the same clock keep the order Evropat added them in.
  const steps = payload.statuses.map((row, index) => ({ ...step(row, number), index }))
    .sort((a, b) => b.wall.localeCompare(a.wall) || b.index - a.index);
  const events = steps.map(({ event }) => event);
  // A label printed again, months after a delivery too, says nothing of where the parcel is.
  const moved = events.some((event) => event.stage && event.stage !== 'registered');
  const told = moved ? events.filter((event) => event.stage !== 'registered') : events;
  const newest = told[0]!;
  const stage = told.find((event) => event.stage)?.stage as Stage | undefined;
  const delivery = stage === 'delivered' ? events.find((event) => event.stage === 'delivered') : undefined;
  // Only the round that is on or that delivered has a courier: one who missed the recipient is not told once the parcel is back at an office.
  const latest = steps.slice(0, sinceLastMove(events).length);
  const informationOf = (wanted: Stage) => latest.find(({ event }) => event.stage === wanted)?.information ?? '';
  const courier = stage === 'out_for_delivery' || stage === 'delivered' ? worded(COURIER.exec(informationOf('out_for_delivery'))?.[1], 80) : '';
  const [, name, remark] = stage === 'delivered' ? TAKEN.exec(informationOf('delivered')) ?? [] : [];
  const signer = worded(name, 120);
  const note = worded(remark, 300);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(delivery?.time ? { delivered_at: delivery.time } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(note ? { delivery_note: note } : {}),
    ...(courier ? { courier_name: courier } : {}),
    timezone: ZONE,
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
