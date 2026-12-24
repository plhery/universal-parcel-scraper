/**
 * ANNTO's waybill query. Its order page asks `api-lots/public/waybill/tracking/portal` with the number as
 * `keyword` and draws the reply in the browser. A known number gets code `"0"` and the related orders in `data`,
 * each with its customer order number and its waybills, or rows of its own when it has none. A waybill carries
 * its number, a status and its `trackings` rows, newest first: a stage code the page draws as a heading, a
 * time, and a remark it shows under it. An unknown number gets code `"0"` and an empty `data`. After frequent
 * lookups the query answers code `"2"`, asking for a picture code, and an error code `"010000"` with a message.
 *
 * A waybill of another courier names it (`expressName`, `expressNo`), as the parcels ANNTO hands to YTO do.
 *
 * The reader keeps the rows' stage, time and remark, that courier, and who its remarks say took or holds the parcel.
 * It reads nothing else, such as the map's positions.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { handoffOf } from '../jdxexpress/flowlink.js';
import { anntoStageName, statusMap } from './status.js';

export const PROVIDER = 'ANNTO';
export const ANNTO_MAX_BYTES = 1024 * 1024;
const MAX_ORDERS = 50;
const MAX_EVENTS = 600;
// The query takes numbers split by commas; the adapter asks one, an order or waybill number.
const NUMBER = /^(?=[A-Za-z-]*\d)[A-Za-z0-9-]{6,40}$/;
// The page splits a row's time on its space into a date and a time.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/;
// The error answer to a wrong or spent picture code.
const REFUSED_CODE = /验证码/u;

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const pad = (value: number) => String(value).padStart(2, '0');

/** An ANNTO order or waybill number, without surrounding spaces. */
export function normalizeAnntoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.trim() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters, digits and dashes`);
  return number;
}

/** The reply's code: `"0"` answers, `"2"` asks a picture code, `"010000"` is an error. */
export function anntoReplyCode(body: string): string | null {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && typeof reply.code === 'string' ? reply.code : null;
  } catch {
    return null;
  }
}

/** Whether the reply asks a picture code, or refuses the one sent, rather than answering for the number. */
export function wantsAnntoCode(body: string): boolean {
  const code = anntoReplyCode(body);
  if (code === '2') return true;
  if (code !== '010000') return false;
  const reply = JSON.parse(body) as Record<string, unknown>;
  return REFUSED_CODE.test(text(reply.msg, 200));
}

/** A row's wall clock, with the instant used only to order rows. */
function readClock(raw: unknown): { local: string; order: number } | null {
  const match = CLOCK.exec(text(raw, 40));
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const [hour, minute, second] = [Number(match[4]), Number(match[5]), Number(match[6] ?? 0)];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second) return null;
  return { local: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`, order: check.getTime() };
}

const same = (value: unknown, number: string) => text(value, 64).toUpperCase() === number.toUpperCase();
const waybillsOf = (order: Record<string, unknown>): unknown[] => (Array.isArray(order.waybills) ? order.waybills : []);

/**
 * The waybills the number names, as row lists: the waybill it names; otherwise every waybill of the order it
 * names, or of every related order when it names none of them, as the page lists them all.
 */
function pickRows(orders: Record<string, unknown>[], number: string): { rows: unknown[][]; status: string; waybills: Record<string, unknown>[] } {
  for (const order of orders) {
    const waybill = waybillsOf(order).find((candidate) => isRecord(candidate) && same(candidate.expressNo, number));
    if (isRecord(waybill)) return { rows: [listOf(waybill.trackings)], status: text(waybill.orderStatus, 80), waybills: [waybill] };
  }
  const named = orders.filter((order) => same(order.customerOrderNo, number));
  const chosen = named.length ? named : orders;
  const rows: unknown[][] = [];
  const picked: Record<string, unknown>[] = [];
  for (const order of chosen) {
    const waybills = waybillsOf(order);
    if (!waybills.length) rows.push(listOf(order.trackings));
    for (const waybill of waybills) {
      if (!isRecord(waybill)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill`);
      rows.push(listOf(waybill.trackings));
      picked.push(waybill);
    }
  }
  return { rows, status: picked.length === 1 ? text(picked[0]!.orderStatus, 80) : '', waybills: picked };
}

function listOf(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  return value;
}

/** The rows of the waybills the number names, newest first. */
export function parseAnntoReply(body: string, raw: string): CarrierResult {
  const number = normalizeAnntoNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.code !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (wantsAnntoCode(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} asked a picture code`);
  if (reply.code === '010000') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  if (reply.code !== '0' || !Array.isArray(reply.data) || reply.data.length > MAX_ORDERS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an answer the page does not draw`);
  }
  if (!reply.data.length) throw new NotFoundError(PROVIDER);
  if (!reply.data.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  const { rows, status, waybills } = pickRows(reply.data, number);
  if (rows.reduce((sum, list) => sum + list.length, 0) > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const row of rows.flat()) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const code = text(row.stage, 40);
    // The page shows the remark under the stage's heading.
    const description = text(row.remark, 500) || text(row.nodeDesc, 300) || anntoStageName(code);
    if (!description) continue;
    const clock = readClock(row.acceptTime);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const key = JSON.stringify([clock.local, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = code ? statusMap.stage(code, description) : undefined;
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    kept.push({ at: clock.order, index: kept.length, event: { local_time: clock.local, description, ...(code ? { provider_code: code } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  // The order is booked, but without a row to show.
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; for one time, the earlier row in the reply first, as the page lists them.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // Several waybills can have a courier each, so only one alone names the parcel's.
  const courier = waybills.length === 1 ? handoffOf({ OtherName: waybills[0]!.expressName, OtherNum: waybills[0]!.expressNo }, number) : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: status || latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    // Rows of several waybills or orders belong to different parcels.
    ...(rows.length > 1 ? {} : relayedFields(events, stage)),
    ...(courier ? { delivery_carrier: courier.carrier, delivery_tracking_number: courier.number } : {}),
    events,
  };
}
