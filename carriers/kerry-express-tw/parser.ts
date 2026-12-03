/**
 * KE's tracker. Its form takes a picture code, then sends the browser to
 * `/tools/positchecking_listForKtj.aspx?searchNumber=<number>`, whose script posts the number as a JSON string
 * (`queryId`) with `Action=getKtjData` to `/Handler.aspx`. That handler reads Kerry TJ's records and needs neither
 * the code nor a session. It answers a JavaScript object literal, `({success, msg})`, whose `msg` is a JSON string:
 * `{statusCode, result, error}`. A number it holds gets one entry in `result`, with `pieces` and its rows in
 * `course`, newest first: the status name (`statusIdName`), date (`processCargoCrtDate`), time
 * (`processCargoCrtTime`) and station (`processDepotIdName`). A number it does not hold gets an empty `result`.
 *
 * The page shows each date and time as it comes. Every station is in Taiwan, so they are wall clocks on Taiwan's
 * clock. Only those four fields of a row are read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { keMappedStage, keStatusName, statusMap } from './status.js';

export const PROVIDER = 'KE Kerry Express';
export const KE_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The form takes 8, 10 or 11 digits.
const NUMBER = /^(?:\d{8}|\d{10,11})$/;
// `({success:true,msg: "..."})`: the flag and the JSON string, which JSON reads as a string literal.
const REPLY = /^\(\s*\{\s*success\s*:\s*(true|false)\s*,\s*msg\s*:\s*("(?:[^"\\]|\\.)*")\s*\}\s*\)\s*;?$/su;
// A date, in the Gregorian or Minguo year, with an optional midnight time.
const DATE = /^(\d{3,4})[/-](\d{1,2})[/-](\d{1,2})(?:[T ]00:00(?::00(?:\.0+)?)?)?$/;
// A time, alone or after a date.
const TIME = /^(?:\d{3,4}[/-]\d{1,2}[/-]\d{1,2}[T ])?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
// The Minguo calendar counts years from 1912.
const MINGUO = 1911;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const pad = (value: number) => String(value).padStart(2, '0');

/** A KE number: its digits, without spaces or dashes. */
export function normalizeKeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 8, 10 or 11 digits`);
  return number;
}

/** A row's wall clock from its date and time, checked as a real date and time, and its order on Taiwan's clock. */
function readClock(date: string, time: string): { local: string; order: number } | null {
  const day = DATE.exec(date), clock = TIME.exec(time);
  if (!day || !clock) return null;
  const year = Number(day[1]) + (day[1]!.length === 3 ? MINGUO : 0);
  const [month, dayOfMonth, hour, minute, second] = [day[2], day[3], clock[1], clock[2], clock[3] ?? '0'].map(Number) as
    [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, dayOfMonth, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== dayOfMonth
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second) return null;
  const local = `${year}-${pad(month)}-${pad(dayOfMonth)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
  return { local, order: Date.parse(`${local}+08:00`) };
}

/** The handler's reply: the number's rows newest first, staged by their names. */
export function parseKeReply(body: string, raw: string): CarrierResult {
  normalizeKeNumber(raw);
  const outer = REPLY.exec(body.trim());
  if (!outer) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply in another layout`);
  if (outer[1] !== 'true') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  let reply: unknown;
  try {
    reply = JSON.parse(JSON.parse(outer[2]!) as string);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a message that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid message`);
  if (String(reply.statusCode) !== '200') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  if (!Array.isArray(reply.result)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid result`);
  if (!reply.result.length) throw new NotFoundError(PROVIDER);
  const entry: unknown = reply.result[0];
  if (!isRecord(entry) || !Array.isArray(entry.course) || entry.course.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of rows`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of entry.course) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.statusIdName, 200);
    if (!description) continue;
    const clock = readClock(text(row.processCargoCrtDate, 40), text(row.processCargoCrtTime, 40));
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const location = text(row.processDepotIdName, 120);
    const key = JSON.stringify([clock.local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = keMappedStage(description);
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    const event: CarrierEvent = { local_time: clock.local, description, ...(location ? { location } : {}), provider_code: keStatusName(description),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }
  // Kerry TJ holds the number, but without a row to show.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => order.get(b)! - order.get(a)!);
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
