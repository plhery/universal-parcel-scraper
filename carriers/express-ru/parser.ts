/**
 * Express.Ru's tracking page, www.express.ru/office/tracking, and its tracking box on every page.
 *
 * The box posts `track_code`, `number`, `isForm=1` and `lang` to `/office/tracking`, which answers
 * `{status, error, result}`. `result` lists each shipment found: its number (`trackingNumber`), its points of departure
 * and receipt (`from`, `to`) and its rows (`statuses`: `title`, `details`, `date`), where an order's row can hold a
 * waybill's own rows (`statuses.statuses`). The box words an empty or null `result` as a delay or missing
 * information, not as an unknown number.
 *
 * The page asks `/api/tracking?track_code=<number>&key=<page key>&only_bill=on` for a waybill's rows, which answers
 * `{status: "ok", error: false, result: {<number>: [{status, note, date}]}}`, and for a number it does not hold
 * `{status: "error", error: true, errors: {errors: ["Отправление с указанным номером не зарегистрировано. …"]}}`
 * ("no shipment is registered under this number").
 *
 * The rows' notes (`details`, `note`) can name the courier: "Курьер: <name>".
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { EXPLICIT_OFFSET_PATTERN, explicitOffsetTime } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Express.Ru';
export const EXPRESS_RU_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
const MAX_SHIPMENTS = 20;
// An order as the page and the API guide print it: Web- and ten digits.
const ORDER = /^WEB-?(\d{10})$/;
// Waybills are WEBN and digits, and customers can number their own: taken as 5 to 40 letters, digits and hyphens with
// a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "14.03.2013 9:23:48", as the API guide shows a row's date, or "2013-03-14 09:23:48"; the time and its seconds optional.
const DOTTED = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const DASHED = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?)?$/;
// The service's answer for a number it does not hold.
const UNREGISTERED = /не\s+зарегистрирован/i;

// The wordings the API guide gives, with the stage each gives (statuses.json). Others take the shared wording rules.
const STAGES: ReadonlyMap<string, Stage> = new Map(Object.entries({
  'Оформлена накладная': 'registered',
  'Груз передан на доставку курьеру. Ожидайте получения': 'out_for_delivery',
} satisfies Record<string, Stage>).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
const STATUS_MAP: CarrierStatusMap = { stage: (_code, wording) => STAGES.get(wording), gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
// The page and the library write a number with or without its hyphens.
const sameNumber = (value: unknown, number: string) =>
  typeof value === 'string' && squeeze(value).replaceAll('-', '') === number.toUpperCase().replaceAll('-', '');
const pad = (value: string) => value.padStart(2, '0');

/** An Express.Ru order or waybill number, upper case and without spaces; an order as the page prints it. */
export function normalizeExpressRuNumber(raw: string): string {
  const typed = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  const order = ORDER.exec(typed);
  if (order) return `Web-${order[1]}`;
  if (!NUMBER.test(typed)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return typed;
}

/** A row's date: an instant when it carries an offset, else its wall clock or its day. Rows give no zone. */
function clockOf(value: unknown): { clock: { time: string } | { local_time: string }; at: number } {
  const raw = clean(value, 40);
  const fail = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row date`);
  if (EXPLICIT_OFFSET_PATTERN.test(raw) && /\d[ T]\d/.test(raw)) {
    const parsed = explicitOffsetTime(raw);
    if (!parsed) throw fail();
    return { clock: { time: parsed.iso }, at: parsed.timestamp };
  }
  const dotted = DOTTED.exec(raw);
  const dashed = dotted ? null : DASHED.exec(raw);
  if (!dotted && !dashed) throw fail();
  const [year, month, day] = dotted ? [dotted[3]!, dotted[2]!, dotted[1]!] : [dashed![1]!, dashed![2]!, dashed![3]!];
  const [hour, minute, second] = (dotted ?? dashed!).slice(4, 7);
  const date = `${year}-${pad(month)}-${pad(day)}`;
  const local = hour === undefined ? date : `${date}T${pad(hour)}:${minute}:${pad(second ?? '00')}`;
  const at = Date.parse(`${hour === undefined ? `${date}T00:00:00` : local}Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, local.length) !== local) throw fail();
  return { clock: { local_time: local }, at };
}

function parseJson(body: string): Record<string, unknown> {
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('error' in reply) || !('result' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return reply;
}

interface Row { description: string; date: unknown; note: string }

// "Груз передан на доставку. Курьер: <name>", as the API guide shows a row's note.
const COURIER = /(?:^|[\s.,;])Курьер:\s*(\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’.-]*){0,3})/u;

/** The rows, newest first, with the stage the guide's wordings or the shared wording rules give them. */
function resultOf(rows: readonly Row[]): CarrierResult {
  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number; note: string }[] = [];
  for (const { description, date, note } of rows) {
    if (!description) continue;
    const { clock, at } = clockOf(date);
    const key = JSON.stringify([clock, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = STAGES.get(normalizeStatusWording(description));
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    const staged = mapped ? { stage: mapped, stage_source: 'carrier_map' }
      : worded!.source !== 'none' ? { stage: worded!.stage, stage_source: worded!.source } : {};
    kept.push({ at, index: kept.length, note, event: { ...clock, description, ...staged } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the order the reply gives.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    // The one who brings the parcel, not who collected it.
    ...courierFields(kept.map(({ event, note }) => (event.stage === 'out_for_delivery' ? { name: COURIER.exec(note)?.[1] } : null))),
    events,
  };
}

/** A shipment's rows as the box draws them, with the rows of a waybill nested under an order's row. */
function boxRows(shipment: Record<string, unknown>, depth = 0): Row[] {
  const rows = shipment.statuses ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  return (rows as unknown[]).flatMap((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const own = { description: textFromHtml(row.title, 300), date: row.date, note: textFromHtml(row.details, 500) };
    return isRecord(row.statuses) && depth < 2 ? [own, ...boxRows(row.statuses, depth + 1)] : [own];
  });
}

/**
 * The box's answer for one number: the shipment's rows, or null when it lists none, which the page does not call an
 * unknown number.
 */
export function parseExpressRuBox(body: string, raw: string): CarrierResult | null {
  const number = normalizeExpressRuNumber(raw);
  const reply = parseJson(body);
  if (reply.error !== false) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (reply.result === null || (Array.isArray(reply.result) && !reply.result.length)) return null;
  if (!Array.isArray(reply.result) || reply.result.length > MAX_SHIPMENTS || !reply.result.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment list`);
  }
  const listed = reply.result as Record<string, unknown>[];
  // The box heads each shipment with its number; it must be the number asked.
  const shipment = listed.find((item) => sameNumber(item.trackingNumber, number))
    ?? (listed.length === 1 && !clean(listed[0]!.trackingNumber, 64) ? listed[0] : undefined);
  if (!shipment) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const destination = textFromHtml(shipment.to, 200);
  return { ...resultOf(boxRows(shipment)), ...(destination ? { receiver_address: destination } : {}) };
}

/** The waybill service's answer for one number: its rows, or not found when it says no shipment is registered. */
export function parseExpressRuStatuses(body: string, raw: string): CarrierResult {
  const number = normalizeExpressRuNumber(raw);
  const reply = parseJson(body);
  if (reply.error !== false) {
    const errors = isRecord(reply.errors) && Array.isArray(reply.errors.errors) ? reply.errors.errors as unknown[] : [];
    if (errors.some((error) => UNREGISTERED.test(clean(error, 300)))) {
      throw new NotFoundError(PROVIDER, `${PROVIDER} has no shipment registered under this number`);
    }
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (!isRecord(reply.result) || !Object.keys(reply.result).length) {
    if (reply.result === null || Array.isArray(reply.result) || isRecord(reply.result)) {
      throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without a shipment`);
    }
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid result`);
  }
  // The page reads the rows under the number it asked.
  const key = Object.keys(reply.result).find((name) => sameNumber(name, number));
  if (key === undefined) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = reply.result[key];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  return resultOf((rows as unknown[]).map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    return { description: textFromHtml(row.status, 300), date: row.date, note: textFromHtml(row.note, 500) };
  }));
}
