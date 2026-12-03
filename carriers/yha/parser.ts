/**
 * YHA's tracking page, `www.yha56.com/page/indexDetail/indexDetail2.html`, asks
 * `www.yiwenjin.cn/system-service/api/trace/getTraceList` (越航数字智能, YHA's own system) with the number as
 * `jobnos` and `noList`. The reply is `{code, success, data: {list}}`, one entry per number in `noList`, in order:
 * `{manifestId, result}`, whose rows are `{scanDatetime, scanStation, remark, scanStatus}`. A number it does not
 * hold comes back as an entry without a manifest or a row.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, yhaStage } from './status.js';

export const CARRIER = 'yha';
export const PROVIDER = 'YHA Logistics';
// A waybill's reply is a few kilobytes.
export const YHA_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends the number as typed. Taken here as one number of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T", seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T]([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.\d{1,7})?$/;

const pad = (value: string) => value.padStart(2, '0');

/** A YHA number, upper case and without spaces. */
export function normalizeYhaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The reply writes no zone, and rows are made in several countries. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(clean(value, 40));
  const date = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!match || !date) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  return `${date}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. Any code but 0 is an unfinished lookup. The list holds one entry per number asked, so
 * an answer with another count is refused. An entry without a manifest or a row is not found; a manifest with no row
 * is listed without a history. Rows keep their wall clock, newest first, with their place; the row's status, or else
 * its record, stages it by the shared wording rules.
 */
export function parseYha(payload: unknown, raw: string): CarrierResult {
  normalizeYhaNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 0 || payload.success === false) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const list = isRecord(payload.data) ? payload.data.list : undefined;
  if (!Array.isArray(list) || !list.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (list.length !== 1) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);
  const entry = list[0]!;
  const rows = entry.result ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid entry`);
  const manifest = cleanScalar(entry.manifestId, 64);
  if (!manifest && rows.length === 0) throw new NotFoundError(CARRIER, `${PROVIDER} has no waybill under this number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    const local = wallClock(row.scanDatetime);
    const remark = clean(row.remark, 500);
    const status = clean(row.scanStatus, 80);
    const description = remark || status;
    if (!description) continue;
    const location = clean(row.scanStation, 200);
    const key = JSON.stringify([local, description, location, status]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = (status && yhaStage(status)) || yhaStage(description);
    events.push({ local_time: local, description, ...(location ? { location } : {}), ...(status ? { provider_code: status } : {}),
      ...(worded ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the waybill without a history`, { reason: 'listed' });
  // The page shows the rows in the order they come; a list that comes oldest first is turned around.
  if (events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source! } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
