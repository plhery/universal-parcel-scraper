/**
 * Myline's tracking page on myline56.com. It posts the numbers, one a line, to its TMS's open service
 * `www.myline56.com/tms-saas-web-wechat-app/queryTraceToWebList` as the form `head={}&body={"noList": …}`, which answers
 * `{result_code, message, body}`; `body` is the JSON text of a list with an entry per number: its numbers (`jobno`,
 * `refno`) and its rows (`podInfoDTOList`: `scanTime`, `scanStation`, `remark`). The page takes the entry whose
 * `jobno` or `refno` is the number asked. For a number the firm does not hold, the entry only echoes it as `jobno`. The
 * page shows that, and an entry without rows, as a number it cannot find, so the two cannot be told apart.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Myline';
export const MYLINE_MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 30;
const MAX_ROWS = 300;
// The page sends what is typed, one number a line: taken here as one number of 5 to 40 letters, digits and hyphens
// with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a T; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?$/;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A Myline number, upper case and without spaces. */
export function normalizeMylineNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The service writes no zone, and rows are written in several countries. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
}

/** The entries of the reply's `body`, which the service sends as JSON text, or as the list itself. */
function entries(body: unknown): Record<string, unknown>[] {
  let list = body;
  if (typeof body === 'string') {
    try {
      list = body.trim() ? JSON.parse(body) : [];
    } catch {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list`);
    }
  }
  if (!Array.isArray(list) || list.length > MAX_ENTRIES) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list`);
  return list.map((entry: unknown) => {
    if (!isRecord(entry)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid entry`);
    return entry;
  });
}

/** The service's reply for one number: the entry's rows newest first, on their wall clocks. */
export function parseMylineReply(body: string, raw: string): CarrierResult {
  const number = normalizeMylineNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, '').trim());
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || typeof reply.result_code !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.result_code !== 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  const list = entries(reply.body);
  // The page takes the entry that names the number; one that names another number is no answer.
  const named = list.filter((entry) => [entry.jobno, entry.refno].some((value) => squeeze(text(value, 64)) === number));
  if (named.length !== 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not answer for the number`);
  const entry = named[0]!;
  const rows = entry.podInfoDTOList ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const time = text(row.scanTime, 40);
    const description = text(row.remark, 500);
    if (!time || !description) continue;
    const local = wallClock(time);
    const location = text(row.scanStation, 120);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, event: { local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) {
    // An entry with rows, or with a number of its own, is a waybill the firm holds. One that only echoes the number is
    // what an unknown number gets, and what a waybill without rows could get too.
    if (rows.length || text(entry.refno, 64)) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    throw new IndeterminateError(PROVIDER, `${PROVIDER} shows no waybill or row under this number`, { reason: 'portal_not_found' });
  }
  // Newest first; rows of one minute keep the order the service lists them in.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
