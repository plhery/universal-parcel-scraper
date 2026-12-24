/**
 * RRS Logistics' order search. Its page posts the number, an empty type and a four-digit picture code to
 * `order/searchOrder`, in the session the picture opened, and draws the reply in the browser. A found order gets
 * `{flag: true, obj: {b2cflag, gdstatus, ddlist}}`: the order's status and its rows, oldest first, each with a
 * message and a time, and for a B2C order a stage heading (`oneNodemes`) the page shows when it changes. Several
 * orders come in `ddMap`, by number, with their statuses in `gdstatusList`. A number it does not hold gets
 * `{flag: false, obj: {flag: "E" | "F"}}`, and a wrong or spent picture code `{flag: false, obj: null}` with a
 * message about the code.
 *
 * The reader keeps the status and the rows' messages and times. It drops anything else a row carries, such as
 * the name the page's script no longer shows. A message is staged without the clauses that name or reach a
 * person: the courier's round names them with their mobile, "日日顺小哥：【<name>】【<mobile>】正在为您派件".
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { zebraSentence, zebraSigner, zebraWording } from '../360zebra/parser.js';

export const PROVIDER = 'RRS Logistics';
export const RRS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
// The page takes any text, up to ten numbers split by commas, and gives a single number no layout.
const NUMBER = /^(?=[A-Za-z-]*\d)[A-Za-z0-9-]{6,32}$/;
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
// The answer to a wrong or spent picture code.
const REFUSED_CODE = /验证码/u;

/** RRS's rows carry wording without codes. The shared rules stage it. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const pad = (value: number) => String(value).padStart(2, '0');

/** An RRS order or waybill number, without surrounding spaces. */
export function normalizeRrsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.trim() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 32 letters, digits and dashes`);
  return number;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** Whether the reply refuses the picture code rather than answering for the number. */
export function refusesRrsCode(body: string): boolean {
  let reply: unknown;
  try { reply = JSON.parse(body); } catch { return false; }
  return isRecord(reply) && reply.flag === false && reply.obj === null && typeof reply.msg === 'string' && REFUSED_CODE.test(reply.msg);
}

/** A row's wall clock, with the instant used only to order rows. */
function readClock(raw: unknown): { local: string; order: number } | null {
  const match = CLOCK.exec(text(raw, 40));
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const [hour, minute, second] = [Number(match[4] ?? 0), Number(match[5] ?? 0), Number(match[6] ?? 0)];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second) return null;
  const date = `${year}-${pad(month)}-${pad(day)}`;
  return { local: match[4] ? `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}` : date, order: check.getTime() };
}

/** The order's rows and status: the single list, or the map's entry for the number. */
function pickOrder(obj: Record<string, unknown>, number: string): { rows: unknown; status: unknown; canonical?: string } {
  if (obj.ddlist !== undefined && obj.ddlist !== null) return { rows: obj.ddlist, status: obj.gdstatus };
  if (!isRecord(obj.ddMap)) return { rows: null, status: obj.gdstatus };
  const keys = Object.keys(obj.ddMap);
  const statuses = Array.isArray(obj.gdstatusList) ? obj.gdstatusList : [];
  const index = keys.indexOf(number) >= 0 ? keys.indexOf(number) : keys.length === 1 ? 0 : -1;
  if (index < 0) throw new SchemaError(PROVIDER, `${PROVIDER} returned other orders than the number`);
  const key = keys[index]!;
  return { rows: obj.ddMap[key], status: statuses[index], ...(key !== number ? { canonical: key } : {}) };
}

/** The order's rows, newest first, staged by their wording. */
export function parseRrsReply(body: string, raw: string): CarrierResult {
  const number = normalizeRrsNumber(raw);
  const reply = parseJson(body);
  if (!isRecord(reply) || typeof reply.flag !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const obj = reply.obj;
  if (reply.flag === false) {
    // E: a number no system of RRS's knows; F: a number its order search found nothing for.
    if (isRecord(obj) && (obj.flag === 'E' || obj.flag === 'F')) throw new NotFoundError(PROVIDER);
    if (refusesRrsCode(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the picture code`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  if (!isRecord(obj) || (obj.b2cflag !== '0' && obj.b2cflag !== '1')) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order the page does not draw`);
  const { rows, status, canonical } = pickOrder(obj, number);
  const current = text(status, 200);
  if (rows === null || rows === undefined) {
    // The page answers that it found no order information; a status says the order exists.
    if (current) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    throw new NotFoundError(PROVIDER);
  }
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const heading = text(row.oneNodemes, 120);
    const message = text(row.message, 500);
    const description = zebraSentence(message) || heading;
    if (!description) continue;
    const clock = readClock(row.datetime);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const key = JSON.stringify([clock.local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    let worded = classifyWording(zebraWording(message) || heading, 'in_transit');
    if (worded.source === 'none' && heading && heading !== description) worded = classifyWording(heading, 'in_transit');
    const event: CarrierEvent = { local_time: clock.local, description,
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; for one time, the later row in the reply first, as the page draws them.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => order.get(b)! - order.get(a)! || position.get(b)! - position.get(a)!);
  const latest = events[0]!;
  // A row that only names a person or a phone moves nothing.
  const lead = leadingScan(events.filter((event) => zebraWording(event.description!)), statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? zebraSigner(lead!.description!) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording:language' } : {}),
    last_status_text: current || latest.description,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...relayedFields(events, stage),
    ...(signer ? { signed_by: signer } : {}),
    ...(canonical ? { canonical_tracking_number: canonical } : {}),
    events,
  };
}
