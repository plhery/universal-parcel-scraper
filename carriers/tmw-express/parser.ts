import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { flowlinkText, handoffOf } from '../jdxexpress/flowlink.js';
import { statusMap, tmwRecordStage, tmwStepStage } from './status.js';

export const PROVIDER = 'tmw-express';
export const TMW_MAX_BYTES = 512 * 1024;

// The label prints the order number as a Code 128 set A barcode, which has no lower case; the
// tracker gives no layout, so a number is letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required!|Access Denied)|g-recaptcha|h-captcha|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// The service's answer for an order it does not have, and for a request without a number.
const NOT_FOUND = '该订单不存在';
const NO_NUMBER = '未传递订单号';
// "2026-03-02 15:05:00": a wall clock, as the staff's date picker and the courier's rows write it.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?$/;
// Steps 0 and 2 have no wording in the tracker's script, which hides them.
const HIDDEN_STEPS = new Set(['0', '2']);
const MAX_ROWS = 300;

// "圆通快递（YTG…）": the last step, once the parcel has a courier in China: its name and its number.
const COURIER = /^([^（()）]{2,20})[（(]\s*([A-Z0-9-]{8,30})\s*[)）]$/i;
// A batch on one flight, which its steps name in place of the order.
const BATCH = /^AIR\d+$/;

/** A number TMW Express's tracker takes: letters and digits, with a digit. */
export function normalizeTmwNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'TMW Express order numbers are 6 to 40 letters and digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const folded = (value: unknown): string => cleanScalar(value, 80).toUpperCase().replace(/[\s./_-]/g, '');

/** A wall clock, or with `dayAtMidnight` the day alone of one at midnight; anything else is a changed reply. */
function clockOf(value: unknown, dayAtMidnight: boolean): string {
  const parts = CLOCK.exec(clean(value, 40));
  const day = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !day || Number(parts[1]) < 2000 || Number(parts[4]) > 23 || Number(parts[5]) > 59 || Number(parts[6] ?? 0) > 59) {
    return invalid('TMW Express returned an unreadable clock');
  }
  const [hour, minute, second] = [parts[4]!.padStart(2, '0'), parts[5]!, parts[6] ?? '00'];
  return dayAtMidnight && hour === '00' && minute === '00' && second === '00' ? day : `${day}T${hour}:${minute}:${second}`;
}

/** A list of the reply's data: absent is empty; anything else than a list of objects is a changed reply. */
function rowsOf(data: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const rows = data[key];
  if (rows === null || rows === undefined) return [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) return invalid(`TMW Express returned an invalid ${key}`);
  return rows;
}

/** A row's event, and its text as the reply gives it. */
interface Scan { event: CarrierEvent; leg: number; order: number; sentence?: string }

/** A step: its number, the wording the reply gives it, and its clock. The first and the last may have no number. */
function stepScan(row: Record<string, unknown>, index: number): Scan | null {
  const code = cleanScalar(row.stepno, 8);
  if (code && !/^\d{1,4}$/.test(code)) return invalid('TMW Express returned a step with an unreadable number');
  if (HIDDEN_STEPS.has(code)) return null;
  const description = clean(row.steptype, 200);
  if (!description) return invalid('TMW Express returned a step without wording');
  // The staff pick a step's time in a date picker, which sets midnight when they pick a day alone.
  const local = clockOf(row.steptime, true);
  const stage = tmwStepStage(code || null, description);
  return { leg: 0, order: Number(code) * 1_000 + index,
    event: { local_time: local, description, ...(code ? { provider_code: code } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) } };
}

/** The step that names the courier in China with its number, when that courier's rules offer it. */
function courierOf(steps: readonly Record<string, unknown>[], number: string) {
  for (const row of steps) {
    const named = cleanScalar(row.stepno, 8) ? null : COURIER.exec(clean(row.steptype, 200));
    const handoff = named && handoffOf({ OtherName: named[1], OtherNum: named[2] }, number);
    if (handoff) return { row, ...handoff };
  }
  return null;
}

/** A row of the Chinese courier that delivers. */
function recordScan(row: Record<string, unknown>, order: number): Scan | null {
  const wording = clean(row.context, 500);
  if (!wording) return invalid('TMW Express returned a courier row without wording');
  // A row that only says whom to call tells nothing about the parcel.
  const description = flowlinkText(wording);
  if (!description) return null;
  // The tracker shows `ftime`; the courier's feed gives the same clock as `time` too.
  const local = clockOf(clean(row.ftime, 40) || row.time, false);
  const staged = tmwRecordStage(description);
  return { leg: 1, order, sentence: wording, event: { local_time: local, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) } };
}

/** Newest first; on one clock the courier's rows come after the steps, and later steps after earlier ones. */
const newestFirst = (left: Scan, right: Scan): number => {
  const [a, b] = [left.event.local_time!, right.event.local_time!];
  return (a < b ? 1 : a > b ? -1 : 0) || right.leg - left.leg || right.order - left.order;
};

/**
 * The reply of `POST /qt/order/searchAirStep` for one order number, which the tracker on
 * tmw-express.com.au and the label's page make. An order it does not have is `code` `fail`
 * with `该订单不存在`; another failure says nothing about the order. A found order is `code`
 * `success` with the steps TMW Express's staff entered (`airStepList`) and the rows of the
 * Chinese courier that delivers it (`logisticsrecordList`). A step names the order asked, or the
 * batch of its flight (`AIR…`), as `doccode`.
 */
export function parseTmw(payload: unknown, raw: string): CarrierResult {
  const number = normalizeTmwNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'string') return invalid('TMW Express returned an invalid envelope');
  if (payload.code === 'fail') {
    const message = clean(payload.msg, 80);
    if (message === NOT_FOUND && payload.data == null) throw new NotFoundError(PROVIDER, 'TMW Express does not have this order');
    // The service read no number from the request, which carried one: the request changed.
    if (message === NO_NUMBER) return invalid('TMW Express read no number from the lookup');
    throw new IndeterminateError(PROVIDER, 'TMW Express did not complete the lookup');
  }
  if (payload.code !== 'success' || !isRecord(payload.data)) return invalid('TMW Express returned an unexpected reply');
  const data = payload.data;
  const steps = rowsOf(data, 'airStepList');
  const records = rowsOf(data, 'logisticsrecordList');
  const named = [data, ...steps].flatMap((part) => [part.docnewcode, part.doccode])
    .filter((own) => own != null && own !== '' && !BATCH.test(folded(own)));
  if (named.some((own) => folded(own) !== number)) throw new IndeterminateError(PROVIDER, 'TMW Express answered for another order');

  // The courier's rows come newest first or oldest first, as its feed gives them.
  const clocks = records.map((row) => clean(row.ftime, 40) || clean(row.time, 40));
  const oldestFirst = clocks.length > 1 && clocks[0]! < clocks.at(-1)!;
  const courier = courierOf(steps, number);
  const scans = [...steps.map((row, index) => (row === courier?.row ? null : stepScan(row, index))),
    ...records.map((row, index) => recordScan(row, oldestFirst ? index : -index))]
    .filter((scan): scan is Scan => scan !== null).sort(newestFirst);
  // The order is known, but neither its steps nor its courier show anything yet.
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'TMW Express has the order without a step', { reason: 'listed' });
  const events = scans.map(({ event }) => event);
  const sentences = new Map(scans.map(({ event, sentence }) => [event, sentence]));
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(events[0]!.provider_code ? { provider_code: events[0]!.provider_code } : {}),
    last_status_text: events[0]!.description!,
    last_update: null,
    last_update_local: events[0]!.local_time!,
    expected_delivery: null,
    // The rows as the courier wrote them name the courier of the round, who signed and the station.
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    ...(courier ? { destination_country: 'CN', delivery_carrier: courier.carrier, delivery_tracking_number: courier.number } : {}),
    events,
  };
}

/** One reply of the lookup: its JSON, or a verification page, or a changed service. */
export function parseTmwReply(body: string, raw: string): CarrierResult {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'TMW Express answered with a verification page', { cause });
    throw new SchemaError(PROVIDER, 'TMW Express answered with a page instead of its tracking JSON', { cause });
  }
  return parseTmw(payload, raw);
}
