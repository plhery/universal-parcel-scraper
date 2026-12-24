import { chengyangexText } from '../chengyangex/parser.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { kylm360Stage, statusMap } from './status.js';

export const PROVIDER = 'Kuaiyun Lianmeng';
export const CARRIER = 'kylm360';
// A waybill's rows are a few kilobytes.
export const KYLM360_MAX_BYTES = 256 * 1024;

// Eleven digits on the public sample; the page's field keeps letters, digits, dots and slashes, up to 30.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
// "2023-05-30 22:47:45": the wall clock the system writes, without a zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const MAX_ROWS = 300;

/** A number for Kuaiyun Lianmeng's tracker, without spaces or hyphens. */
export function normalizeKylm360Number(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Kuaiyun Lianmeng numbers are 6 to 30 letters and digits');
  return number;
}

/** The reply's JSON; a bot check in its place is a challenge, anything else a changed reply. */
export function kylm360Json(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { cause });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

/** A row's wall clock to the second; a time the calendar has not is a changed reply. */
function wallClock(value: unknown): string {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  return local;
}

/**
 * The waybill's rows, newest first. The reply lists them oldest first, each a sentence (`context`) that
 * leads with the member's station; each keeps its wall clock alone, since the reply states no zone. A clause
 * that names a person or gives a phone is left out, and a repeated row is read once. `sentences` keeps
 * each row's whole sentence, which names the courier and who signed.
 */
function rowsOf(rows: readonly unknown[], sentences: Map<CarrierEvent, string>): CarrierEvent[] {
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  const seen = new Set<string>();
  const read: { local: string; index: number; event: CarrierEvent }[] = [];
  for (const [index, row] of rows.entries()) {
    if (!isRecord(row) || typeof row.context !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(row.time);
    const description = chengyangexText(row.context.slice(0, 2000));
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = kylm360Stage(description);
    const event: CarrierEvent = {
      local_time: local, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    sentences.set(event, row.context);
    read.push({ local, index, event });
  }
  return read.sort((left, right) => (left.local < right.local ? 1 : left.local > right.local ? -1 : right.index - left.index))
    .map((row) => row.event);
}

/**
 * One waybill's history from `track/info`, `{success, code, message, data}`. `success` with code 200 and
 * no rows is what the tracker answers for a number it does not know, and its page shows 未查询到轨迹信息 for
 * it; any other refusal is inconclusive. The reply does not repeat the number: the service is asked for the
 * whole number as `code`.
 */
export function parseKylm360(payload: unknown, raw: string): CarrierResult {
  normalizeKylm360Number(raw);
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!payload.success || payload.code !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(payload.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const sentences = new Map<CarrierEvent, string>();
  const events = rowsOf(payload.data, sentences);
  if (!payload.data.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without a readable sentence`);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}
