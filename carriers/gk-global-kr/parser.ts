/**
 * GK Global's tracker at gkglobal.co.kr/invoice/invoice.php. The page posts `num=<number>` to `/invoice/tracking.php`,
 * which answers a JSON object after a few line breaks: `{page, total, records, rows}`. When `records` is above zero, the
 * page lights one of four steps by `level`, each with its own sentence, heads the table with the waybill (`invoiceNo`)
 * and draws one row for each of the first `records` entries of `rows`: step (`kind`), time (`time`), current place
 * (`where`) and delivery status (`kind2`). Otherwise it says it holds no delivery information: `records` 0 is not found.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'GK Global';
export const GK_GLOBAL_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The form takes up to 20 digits and asks for the number without hyphens; taken here as 6 to 20 digits.
const NUMBER = /^\d{6,20}$/;
// "2026-03-10 15:30:00", with dots or slashes, a T, or without seconds or a time; or "20260310153000" and its shorter forms.
const CLOCK = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})\.?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,6})?)?$/;
const PACKED = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?$/;

/** The page's four steps by level, with the sentence it writes under the lit step and the stage it gives. */
const LEVELS: readonly (readonly [string, Stage])[] = [
  ['주문이 정상적으로 접수되었습니다.', 'registered'],
  ['기사가 배차되어 상차중입니다.', 'accepted'],
  ['고객님께 배송중입니다.', 'out_for_delivery'],
  ['고객님께 배송이 완료 되었습니다.', 'delivered'],
];

/** The step the page lights for a level, 1 to 4, compared as its script does: the number or its digit. */
export function gkGlobalLevel(level: unknown): { sentence: string; stage: Stage } | undefined {
  const value = typeof level === 'string' && /^[1-4]$/.test(level) ? Number(level) : level;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > LEVELS.length) return undefined;
  const [sentence, stage] = LEVELS[value - 1]!;
  return { sentence, stage };
}

// No row wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => cleanScalar(value, max);
const pad = (value: string | undefined) => (value ?? '0').padStart(2, '0');

/** A GK Global waybill: its digits, without the spaces and hyphens the form leaves out. */
export function normalizeGkGlobalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 6 to 20 digits`);
  return number;
}

/** A row's wall clock. The page writes no zone; a date alone is that day at midnight. */
function wallClock(value: unknown): string {
  const written = text(value, 40);
  const match = CLOCK.exec(written) ?? PACKED.exec(written);
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((part) => Number(part ?? 0)) as
    [number, number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour
    || minute > 59 || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2])}-${pad(match[3])}T${pad(match[4])}:${pad(match[5])}:${pad(match[6])}`;
}

/** The count of rows the page draws, a number or its digits as the script compares it. */
function recordCount(value: unknown): number {
  const count = typeof value === 'string' && /^\d{1,4}$/.test(value.trim()) ? Number(value) : value;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid count`);
  return count;
}

/** The tracker's answer for one waybill: its rows newest first, on their wall clocks, staged by the page's step. */
export function parseGkGlobalReply(body: string, raw: string): CarrierResult {
  const number = normalizeGkGlobalNumber(raw);
  // The page draws nothing for an empty answer.
  if (!body.trim()) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  let reply: unknown;
  try {
    reply = JSON.parse(body.trim());
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('records' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const count = recordCount(reply.records);
  if (count === 0) throw new NotFoundError(PROVIDER, `${PROVIDER} has no delivery information under this number`);
  if (count > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);
  // The page heads its table with the waybill; one that names another number is not this parcel.
  const named = text(reply.invoiceNo, 64).replace(/[\s-]+/gu, '');
  if (named && named !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  // The page reads rows[0] to rows[records - 1], from a list or from an object keyed by position.
  const rows = reply.rows;
  if (!isRecord(rows) && !Array.isArray(rows)) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (let index = 0; index < count; index++) {
    const row: unknown = Array.isArray(rows) ? rows[index] : rows[String(index)];
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const step = text(row.kind, 200);
    const state = text(row.kind2, 300);
    const description = step && state && step !== state ? `${step} - ${state}` : step || state;
    // A row without wording or a clock says nothing that can be placed among the others.
    if (!description || !text(row.time, 40)) continue;
    const local = wallClock(row.time);
    const location = text(row.where, 120);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index, event: { local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first. Rows of one clock follow the direction the list runs in: oldest first unless its first row is newer
  // than its last.
  const newestFirst = kept[0]!.event.local_time! > kept.at(-1)!.event.local_time!;
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || (newestFirst ? a.index - b.index : b.index - a.index));
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  // The page lights the step for the waybill's level; without a level it names, the rows set the stage.
  const level = gkGlobalLevel(reply.level);
  const lead = level ? undefined : leadingScan(events, STATUS_MAP);
  const stage = level?.stage ?? lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: level ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
