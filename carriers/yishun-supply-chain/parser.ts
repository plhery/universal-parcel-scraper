/**
 * Yishun Supply Chain's tracking page on flashexp.com.cn. The page posts `{bills}` to `/api/track`, which answers
 * `{results}`: per number its `billid`, and either `error` with a `description` or the waybill's transfer number
 * (`transbillid`), its rows (`items`: `date`, `location`, `detail`) and a linked waybill (`follow`) with rows of its
 * own. A number the firm does not hold gets `error` and "查询不到" ("not found"). The destination is read when it is
 * a country; the summary wording is not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { chineseCountryCode } from '../linhan/countries.js';

export const PROVIDER = 'Yishun Supply Chain';
export const YISHUN_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page takes one number a line; taken here as one number of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const ONWARD = /^[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a T; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?$/;
// The answer for a number the firm does not hold.
const UNKNOWN = '查询不到';
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A Yishun number, upper case and without spaces. */
export function normalizeYishunNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The page writes no zone, and rows are written in several countries. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
}

/** A list of rows as the page draws them. */
function rowsOf(value: unknown): Record<string, unknown>[] {
  const rows = value ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  return rows;
}

/** The page's reply for one number: the waybill's rows and its linked waybill's, newest first, on their wall clocks. */
export function parseYishunReply(body: string, raw: string): CarrierResult {
  const number = normalizeYishunNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (isRecord(reply) && typeof reply.error === 'string' && reply.error) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!isRecord(reply) || !Array.isArray(reply.results) || reply.results.length > 20) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const result: unknown = (reply.results as unknown[]).find((item) => isRecord(item) && squeeze(text(item.billid, 64)) === number);
  if (!isRecord(result)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (result.error) {
    if (text(result.description, 200) === UNKNOWN) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }

  const follow = isRecord(result.follow) && !result.follow.error ? rowsOf(result.follow.items) : [];
  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const row of [...rowsOf(result.items), ...follow]) {
    const description = text(row.detail, 500);
    if (!description) continue;
    const local = wallClock(row.date);
    const location = text(row.location, 120);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, event: { local_time: local, description, ...(location && location !== '-' ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the order the page lists them in.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const onward = squeeze(text(result.transbillid, 64));
  const destination = chineseCountryCode(text(result.destination, 80));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(ONWARD.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    ...(destination ? { destination_country: destination } : {}),
    events,
  };
}
