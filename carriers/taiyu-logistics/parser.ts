import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { TAIYU_LOGISTICS_MAP, taiyuLogisticsStage } from './status.js';

export const PROVIDER = 'Taiyu Logistics';
export const CARRIER = 'taiyu-logistics';
// One parcel's reply is a few kilobytes.
export const TAIYU_LOGISTICS_MAX_BYTES = 512 * 1024;
// No Taiyu Logistics number has been seen, so any waybill-like number is asked: letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/;
const MAX_ROWS = 500;
const UNKNOWN = 'No query information available';

/** A number Taiyu Logistics's lookup can be asked for, without spaces or hyphens. */
export function normalizeTaiyuLogisticsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Taiyu Logistics numbers are six to forty letters and digits');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Taiyu Logistics returned an invalid ${key}`);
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
    throw new SchemaError(PROVIDER, 'Taiyu Logistics returned an invalid scan time');
  }
  return { local_time: local };
}

/**
 * The reply of the site's `/open_api/` lookup: `code`, `msg` and `data`, the parcel's scans
 * (`description` at `date_time`). `code` 1 with "No query information available" and no scans is
 * the tracker's answer for a number it does not know, the only not-found. The reply does not
 * repeat the number; it answers the one number asked. No Taiyu Logistics record has been seen,
 * so the found layout is the one the page's script reads; a scan keeps its wall clock unless it
 * states an offset.
 */
export function parseTaiyuLogistics(payload: unknown, raw: string): CarrierResult {
  normalizeTaiyuLogisticsNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'Taiyu Logistics returned an invalid reply');
  if (payload.code === 1) {
    if (text(payload, 'msg', 200) === UNKNOWN && Array.isArray(payload.data) && !payload.data.length) {
      throw new NotFoundError(PROVIDER, 'Taiyu Logistics has no parcel under this number');
    }
    throw new IndeterminateError(PROVIDER, 'Taiyu Logistics did not complete the lookup');
  }
  // The page reads the scans of a reply with any other code, as the adapter does.
  const rows = payload.data;
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Taiyu Logistics returned invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Taiyu Logistics returned an oversized history');
  const seen = new Set<string>();
  const events: CarrierEvent[] = rows.flatMap((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Taiyu Logistics returned an invalid scan');
    const at = clock(text(row, 'date_time', 40));
    const description = text(row, 'description');
    const key = JSON.stringify([at, description]);
    // A row without wording says nothing, and a repeated one is read once.
    if (!description || seen.has(key)) return [];
    seen.add(key);
    const staged = taiyuLogisticsStage(description);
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
  const staged = leadingScan(events, TAIYU_LOGISTICS_MAP);
  const stage = staged?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
