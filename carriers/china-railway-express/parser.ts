/**
 * China Railway Express's waybill search on 95572.com. Its home page posts `data`, a JSON object with the waybill
 * (`ticketNo`), an empty full number and the picture code, to `webchat/ztky/getadhcx_new`, in the session the
 * picture opened. A lookup gets `{status: 0, data: [...]}`, one item per number: an item with code 200 carries
 * the waybill's rows, oldest first, each with the full waybill number, an operation, its time and a record shown
 * to customers or, without one, the internal record. The page reads any other item, or an item without rows, as
 * a waybill that does not exist. A wrong picture code gets status -4.
 *
 * The full number a row carries is used only to pick the waybill among several items; no reply has shown how it
 * relates to the number asked.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'China Railway Express';
export const CRE_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
// The page's field takes up to 18 letters and digits, and upper-cases K and D.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,18}$/;
const CLOCK = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const REFUSED_CODE = -4;

/** The rows carry wording without codes. The shared rules stage it. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const pad = (value: number) => String(value).padStart(2, '0');

/** A China Railway Express waybill number, upper-cased, without surrounding spaces. */
export function normalizeCreNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.trim().toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 6 to 18 letters and digits`);
  return number;
}

/** Whether the reply refuses the picture code rather than answering for the waybill. */
export function refusesCreCode(body: string): boolean {
  let reply: unknown;
  try { reply = JSON.parse(body); } catch { return false; }
  return isRecord(reply) && reply.status === REFUSED_CODE;
}

/** A row's wall clock, with the instant used only to order rows. */
function readClock(raw: unknown): { local: string; order: number } | null {
  const match = CLOCK.exec(text(raw, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = [1, 2, 3, 4, 5].map((index) => Number(match[index]));
  const second = Number(match[6] ?? 0);
  const check = new Date(Date.UTC(year!, month! - 1, day, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month! - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second) return null;
  return { local: `${year}-${pad(month!)}-${pad(day!)}T${pad(hour!)}:${pad(minute!)}:${pad(second)}`, order: check.getTime() };
}

/** The waybill's rows, newest first, staged by their wording. */
export function parseCreReply(body: string, raw: string): CarrierResult {
  const number = normalizeCreNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.status !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status === REFUSED_CODE) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the picture code`);
  if (reply.status !== 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply.data) || reply.data.length > 10 || !reply.data.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid waybills`);
  }
  // As the page does, only an item with code 200 and rows is a waybill.
  const items = (reply.data as Record<string, unknown>[]).filter((item) => item.code === 200 && Array.isArray(item.result) && item.result.length);
  if (!items.length) throw new NotFoundError(PROVIDER);
  const full = (item: Record<string, unknown>) => text(isRecord((item.result as unknown[])[0]) ? ((item.result as unknown[])[0] as Record<string, unknown>).ticketAllNo : '', 40).toUpperCase();
  const item = items.length === 1 ? items[0]! : items.find((candidate) => full(candidate) === number);
  if (!item) throw new SchemaError(PROVIDER, `${PROVIDER} returned several waybills for one number`);
  const rows = item.result as unknown[];
  if (rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const name = text(row.operateName, 80);
    const description = text(row.outTrackingRecord, 500) || text(row.trackingRecord, 500) || name;
    if (!description) continue;
    const clock = readClock(row.operateTime);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const key = JSON.stringify([clock.local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    let worded = classifyWording(description, 'in_transit');
    if (worded.source === 'none' && name && name !== description) worded = classifyWording(name, 'in_transit');
    const event: CarrierEvent = { local_time: clock.local, description,
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without records`);

  // Newest first; for one time, the later row in the reply first.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => order.get(b)! - order.get(a)! || position.get(b)! - position.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // The page names the waybill's last row's operation as its latest status.
  const lastRow = rows[rows.length - 1];
  const lastName = isRecord(lastRow) ? text(lastRow.operateName, 80) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording:language' } : {}),
    last_status_text: lastName || latest.description,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
