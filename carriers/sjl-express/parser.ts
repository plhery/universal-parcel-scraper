/**
 * SJL Express's tracker. Its tracking page asks `sjlexpress.com/api/searchs/captcha` for a picture code, an SVG
 * whose characters are text, and posts `Num`, `CaptchaValue` and `lang` to `/api/searchs` in the same session. A
 * solved code gets a list with an entry per number: the number (`Num`), `Success`, a `Message` and the rows. The
 * page reads two layouts by `Type`: rows of `content` and `createTime`, or of `Context`, `City` and `Time`. A number
 * the tracker does not hold gets one row without a time that says the parcel has not reached SJL. A spent or wrong
 * code gets `code` 50 instead of a list.
 *
 * The page shows a time as it comes, without a zone: the lines run between China, Taiwan, Korea and Japan.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'SJL Express';
export const SJL_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The page's example is SJL and nine digits; it gives no other layout, so 6 to 30 letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
// "2026-03-14 10:32:05", with or without seconds.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
// The row a number the tracker does not hold gets, in Chinese or English.
const NOT_RECEIVED = /^(?:您的包裹我司暂时未收到或可能在快递路上|Your package has not been received or may be on the way)/iu;

/** SJL's rows are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** An SJL number, upper case and without spaces. */
export function normalizeSjlNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/** A wall clock, checked as a real date and time. */
function readClock(value: string): string | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The entry for one number: its rows newest first, staged by their wording. */
export function parseSjlReply(body: string, raw: string): CarrierResult {
  const number = normalizeSjlNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  // A refused code or another error comes as an object with a code and a message.
  if (isRecord(reply)) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of numbers`);
  // Only the entry that names the whole number is its answer.
  const entry = reply.find((candidate): candidate is Record<string, unknown> => isRecord(candidate)
    && normalizeTrackingNumber(text(candidate.Num, 64)) === number);
  if (!entry) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  if (entry.Success !== true) throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  const rows = entry.Data ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of rows`);
  // Type 0 rows are SJL's own records; the others carry the wording, city and time of the line's carrier.
  const own = entry.Type === 0 || entry.Type === '0';

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let notReceived = false;
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(own ? row.content : row.Context, 500);
    const clock = text(own ? row.createTime : row.Time, 40);
    const location = own ? '' : text(row.City, 160);
    if (!clock && NOT_RECEIVED.test(description)) { notReceived = true; continue; }
    if (!description) continue;
    const local = readClock(clock);
    if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) {
    if (notReceived) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned no rows`);
  }

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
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
    events,
  };
}
