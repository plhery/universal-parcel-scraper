import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { WREA_MAP, wreaStage } from './status.js';

export const PROVIDER = 'WREA';
export const CARRIER = 'wrea';
// One parcel's reply is a few kilobytes.
export const WREA_MAX_BYTES = 512 * 1024;
// No WREA number has been seen, so any waybill-like number is asked: letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/;
const MAX_ROWS = 500;

/** A number WREA's lookup can be asked for, without spaces or hyphens. */
export function normalizeWreaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'WREA numbers are six to forty letters and digits');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `WREA returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A scan's wall clock to the second, or its instant when it states an offset. */
function clock(value: string): Pick<CarrierEvent, 'time' | 'local_time'> {
  const instant = explicitOffsetTime(value);
  if (instant) return { time: instant.iso };
  const match = CLOCK.exec(value);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'WREA returned an invalid scan time');
  }
  return { local_time: local };
}

/**
 * The reply of WREA's `GetTracking` lookup: `datas`, one entry per number with its status, its
 * countries, the last-mile number and its scans (`latestInfo` at `currentTime`). Only the entry
 * whose `tracking_number` is the whole number asked is read. An empty `datas` under `status` 1 is
 * the page's own "系统中暂无该单号" answer, the only not-found. No WREA record has been seen, so
 * the found layout is the one the page's script reads; a scan keeps its wall clock unless it states
 * an offset.
 */
export function parseWrea(payload: unknown, raw: string): CarrierResult {
  const number = normalizeWreaNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'WREA returned an invalid reply');
  // The page reads anything but status 1 as a failed lookup.
  if (payload.status !== 1) {
    if (typeof payload.status === 'number') throw new IndeterminateError(PROVIDER, 'WREA did not complete the lookup');
    throw new SchemaError(PROVIDER, 'WREA returned an invalid reply');
  }
  if (!Array.isArray(payload.datas)) throw new SchemaError(PROVIDER, 'WREA returned an invalid reply');
  if (!payload.datas.length) throw new NotFoundError(PROVIDER, 'WREA has no parcel under this number');
  const bound = payload.datas.filter((item: unknown) => isRecord(item) && typeof item.tracking_number === 'string'
    && normalizeTrackingNumber(item.tracking_number) === number) as Record<string, unknown>[];
  // An answer without the parcel asked, about other parcels or several under the number, says nothing sure about it.
  if (!bound.length) throw new IndeterminateError(PROVIDER, 'WREA did not answer for the parcel asked');
  if (bound.length > 1) throw new IndeterminateError(PROVIDER, 'WREA holds several parcels under the number');
  const item = bound[0]!;
  const rows = item.events ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'WREA returned a parcel with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'WREA returned an oversized history');
  const seen = new Set<string>();
  const events: CarrierEvent[] = rows.flatMap((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'WREA returned an invalid scan');
    const at = clock(text(row, 'currentTime', 40));
    const description = text(row, 'latestInfo');
    const key = JSON.stringify([at, description]);
    // A row without wording says nothing, and a repeated one is read once.
    if (!description || seen.has(key)) return [];
    seen.add(key);
    const staged = wreaStage(description);
    return [{ ...at, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) }];
  });
  if (!events.length) throw new NoHistoryError(PROVIDER);
  // Newest first, when every scan is on the same kind of clock; equal ones keep the tracker's order.
  const keys = events.map((event) => event.time ? Date.parse(event.time) : event.local_time!);
  if (keys.every((key) => typeof key === typeof keys[0])) {
    const order = events.map((event, index) => ({ event, key: keys[index]!, index }));
    order.sort((left, right) => (left.key < right.key ? 1 : left.key > right.key ? -1 : left.index - right.index));
    events.splice(0, events.length, ...order.map(({ event }) => event));
  }
  const latest = events[0]!;
  const staged = leadingScan(events, WREA_MAP);
  // Without a scan the rules read, the parcel's own status wording can still give the stage.
  const summary = text(item, 'status', 120);
  const fallback = staged ? null : summary ? wreaStage(summary) : null;
  const stage = (staged?.stage ?? fallback?.stage) as Stage | undefined;
  const country = countryCode(text(item, 'destination', 80));
  const lastMile = item.last_mile;
  if (lastMile !== null && lastMile !== undefined && !isRecord(lastMile)) throw new SchemaError(PROVIDER, 'WREA returned an invalid last_mile');
  const onward = lastMile ? normalizeTrackingNumber(text(lastMile, 'tracking_number', 64)) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: (staged?.stage_source ?? fallback!.source) } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...(ONWARD.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
