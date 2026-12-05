/**
 * The lookup behind Yes-speed's tracker at www.yes-speed.com:84/track,
 * `GET /prod-api/tmsbusiness/trackEvent/oms/hawbcode/v2?codes=<number>`, which answers `{code, msg, data}`. `data`
 * holds `groupList`, the count of each group, and `trackList`, one record per number asked: its `hawbCode`, its group
 * in `groupCode` (NOT_FOUNT, PRECESSING, WARNING, IN_TRANSIT, RETURNED_BACK or DELIVERED), `lastDescription`,
 * `lastTrackStatusCn`/`lastTrackStatusEn`, `departureCountry(En)`, `destinationCountry(En)`, `trackSub` (the rail of
 * nodes the page draws) and its rows in `trackItemList` (`description`, `oriDescription`, `location`, `occurDate`,
 * `icon`). A number the tracker does not hold gets its record in the NOT_FOUNT group, with `lastTrackStatus` -1.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { statusMap, yesSpeedCodeStage } from './status.js';

export const PROVIDER = 'Yes-speed';
export const CARRIER = 'yes-speed';
// One number's record is a few kilobytes.
export const YES_SPEED_MAX_BYTES = 512 * 1024;
// The box takes a waybill or a customer order number. None has been seen, so any number of six to forty letters and
// digits with a digit is asked.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-10-06 16:45:00": the page shows the first ten characters as the day and the five before the last three as
// the time, so the lookup writes a wall clock without an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?)?$/;
const CODE = /^[A-Z][A-Z_]{1,30}$/;
const NOT_FOUND = 'NOT_FOUNT';
const MAX_RECORDS = 50;
const MAX_ROWS = 300;

/** A number Yes-speed's tracker can be asked for, upper case and without spaces or hyphens. */
export function normalizeYesSpeedNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Yes-speed numbers are six to forty letters and digits');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `Yes-speed returned an invalid ${key}`);
  return clean(String(value), maxLength);
}

function code(row: Record<string, unknown>, key: string): string {
  const value = text(row, key, 40);
  if (value && !CODE.test(value)) throw new SchemaError(PROVIDER, `Yes-speed returned an invalid ${key}`);
  return value;
}

/** A row's wall clock, to the second or the minute as the row gives it, or its day alone. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const day = match ? `${match[1]}-${match[2]}-${match[3]}` : '';
  const time = match?.[4] ? `T${match[4]}${match[5] ? `:${match[5]}` : ''}` : '';
  const local = `${day}${time}`;
  const format = !match?.[4] ? 'yyyy-MM-dd' : match[5] ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd'T'HH:mm";
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat(format) !== local) throw new SchemaError(PROVIDER, 'Yes-speed returned an invalid row time');
  return local;
}

function stageOf(icon: string, description: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const coded = icon ? statusMap.stage(icon, normalizeStatusWording(description)) : undefined;
  if (coded) return { stage: coded, stage_source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

function country(record: Record<string, unknown>, key: string): string | null {
  return countryCode(text(record, `${key}En`, 80)) ?? countryCode(text(record, key, 80));
}

/**
 * The lookup's reply for one number. The record read is the one whose `hawbCode` is the whole number asked; only
 * that record's NOT_FOUNT group is not found, and any other answer is indeterminate.
 */
export function parseYesSpeed(payload: unknown, raw: string): CarrierResult {
  const number = normalizeYesSpeedNumber(raw);
  if (!isRecord(payload) || (typeof payload.code !== 'number' && typeof payload.code !== 'string')) {
    throw new SchemaError(PROVIDER, 'Yes-speed returned an invalid reply');
  }
  if (String(payload.code) !== '200') throw new IndeterminateError(PROVIDER, 'Yes-speed did not complete the lookup');
  const list = isRecord(payload.data) ? payload.data.trackList : undefined;
  if (!Array.isArray(list) || list.length > MAX_RECORDS) throw new SchemaError(PROVIDER, 'Yes-speed returned invalid records');
  const records = list.map((record) => {
    if (!isRecord(record)) throw new SchemaError(PROVIDER, 'Yes-speed returned an invalid record');
    return record;
  }).filter((record) => normalizeTrackingNumber(text(record, 'hawbCode', 80)) === number);
  if (records.length !== 1) throw new IndeterminateError(PROVIDER, 'Yes-speed did not answer with the number asked');
  const record = records[0]!;
  const group = code(record, 'groupCode');
  const rows = record.trackItemList ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Yes-speed returned invalid rows');
  if (group === NOT_FOUND) {
    if (rows.length) throw new IndeterminateError(PROVIDER, 'Yes-speed lists rows for a number it says it does not hold');
    throw new NotFoundError(PROVIDER, 'Yes-speed has no shipment under this number');
  }
  const seen = new Set<string>();
  const events = rows.flatMap((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Yes-speed returned an invalid row');
    // The page heads a row with its description and adds the carrier's own note below it.
    const description = text(row, 'description', 500) || text(row, 'oriDescription', 500);
    if (!description) return [];
    const local = wallClock(text(row, 'occurDate', 40));
    const location = text(row, 'location', 120);
    const icon = code(row, 'icon');
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) return [];
    seen.add(key);
    const event: CarrierEvent = { local_time: local, description, ...(location ? { location } : {}),
      ...(icon ? { provider_code: icon } : {}), ...stageOf(icon, description) };
    return [{ event, index }];
  // Newest first; rows on the same clock keep the lookup's order.
  }).sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || left.index - right.index)
    .map(({ event }) => event);
  const grouped = group ? yesSpeedCodeStage(group) : undefined;
  const lead = grouped ? undefined : leadingScan(events, statusMap);
  const stage = (grouped ?? lead?.stage) as Stage | undefined;
  const summary = text(record, 'lastDescription', 500) || text(record, 'lastTrackStatusEn', 120) || text(record, 'lastTrackStatusCn', 120);
  if (!events.length && !grouped) throw new NoHistoryError(PROVIDER, 'Yes-speed lists the shipment without a history', { reason: 'listed' });
  const destination = country(record, 'destinationCountry');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: grouped ? 'carrier_map' : lead!.stage_source! } : {}),
    ...(group ? { provider_code: group } : {}),
    last_status_text: events[0]?.description ?? (summary || null),
    last_update: null,
    ...(events[0] ? { last_update_local: events[0].local_time! } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
