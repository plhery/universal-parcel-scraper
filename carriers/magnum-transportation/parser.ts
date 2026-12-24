/**
 * Magnum's quick track. Its Track Shipment form opens `cs.magnumlog.com/quick-track.php`, whose
 * script posts the trace type and the number to `api-quick-track.php`. The reply is TruckMate's
 * `OrderRetrievalResponse`: per bill, a header (`HeaderInfo`: `Bill_Number`, padded with spaces,
 * the origin and destination postcodes, the pickup and delivery windows, the actual pickup and
 * delivery, the pallets and the weight in pounds) and its status history (`StatusHistory`:
 * `STATUS_CODE`, `SHORT_DESCRIPTION`, `CHANGED` with its offset, `ZONE_ID`, `CITY`, `PROVINCE`),
 * in no order. A number Magnum does not hold gets one header with every field empty and one empty
 * status row, which the page words "Freight bill not found". Another search can bring back another
 * bill, so the bill's number must be the one asked.
 *
 * The page sorts the history newest first, leaves out the codes of notes, rating, billing queues
 * and credits, and shows each row's description, town and province. The adapter does the same and
 * also drops the back office's audit and billing rows. The destination's
 * postcode is the recipient's address. It leaves out the origin's, the zone, the rows' notes and the pallets.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime, type ParsedTime } from '../../core/time/index.js';
import { cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { BACK_OFFICE_CODES, magnumStage, statusMap } from './status.js';

export const PROVIDER = 'Magnum Transportation';
// A bill's reply is a few kilobytes.
export const MAGNUM_MAX_BYTES = 512 * 1024;
const MAX_BILLS = 20;
const MAX_ROWS = 500;
// Magnum publishes no layout; its freight bills are letters and digits. The page takes up to 60 characters.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,20}$/;
// The codes the page leaves out of the history: notes, rating, billing queues and credits.
const HIDDEN_CODES: ReadonlySet<string> = new Set([
  'NOTES', 'SCSCENT', 'SENDREV', 'CODPAID', 'CODPENDING', 'RATEOK', 'BOLUSA', 'BOL', 'TEMPQUEUE', 'CREDIT', 'REBILL',
]);
// The page's own reading of an error message as a missing bill.
const NOT_FOUND_MESSAGE = /couldn.t find this bill_number|(?:bill[_ ]number|freight bill).*not found|no (?:matching )?shipment|shipment.*not found/i;
// A web page in place of the reply: the firewall's block page or a sign-in.
const PAGE = /^\s*</;
const FINAL: ReadonlySet<Stage> = new Set(['delivered', 'exception']);
const POUNDS_TO_KG = 0.453_592_37;

const text = (value: unknown, max = 120): string => cleanScalar(value, max);
const billOf = (value: unknown): string => text(value, 64).toUpperCase().replace(/\s+/gu, '');

/** A Magnum freight bill number, upper case and without spaces. */
export function normalizeMagnumNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} freight bills are 5 to 20 letters and digits`);
  return number;
}

/** A time with the offset Magnum states (`2026-03-10T14:05:12.345-05:00`), or null. */
const instantOf = (value: unknown): ParsedTime | null => explicitOffsetTime(text(value, 40), 40);

/** The calendar day a window bound names, as Magnum writes it. */
function dayOf(value: unknown): string | null {
  return instantOf(value) ? text(value, 40).slice(0, 10) : null;
}

function weightKg(value: unknown): number | null {
  const pounds = Number(text(value, 16));
  return text(value, 16) && Number.isFinite(pounds) && pounds > 0 ? Math.round(pounds * POUNDS_TO_KG * 1000) / 1000 : null;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (PAGE.test(body)) throw new TransportError(PROVIDER, `${PROVIDER} answered with a page instead of its tracking reply`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

/** The reply as the page unwraps it: a `data` envelope, and a `response` that may be JSON in a string. */
function unpack(reply: unknown): unknown {
  let payload = reply;
  if (isRecord(payload) && payload.status === 'success' && payload.data) payload = payload.data;
  if (isRecord(payload) && payload.response) {
    if (typeof payload.response !== 'string') return payload.response;
    try {
      return JSON.parse(payload.response);
    } catch (cause) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an unreadable reply`, { cause });
    }
  }
  return payload;
}

/** The error a refusal means: a missing bill, a rate limit, or an inconclusive answer. */
function refusal(payload: Record<string, unknown>): never {
  const error = isRecord(payload.ErrorResponse) ? payload.ErrorResponse : {};
  const code = text(error.Code, 40).toUpperCase();
  if (code === 'NOT_FOUND' || NOT_FOUND_MESSAGE.test(text(error.Message, 300))) throw new NotFoundError(PROVIDER);
  if (code === 'RATE_LIMITED') throw new RateLimitedError(PROVIDER);
  throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
}

/** The status rows of a bill, as a list or in `StatusHistoryArray`. */
function rowsOf(order: Record<string, unknown>, header: Record<string, unknown>): unknown[] {
  const source = order.StatusHistory ?? header.StatusHistory ?? [];
  const rows = isRecord(source) ? source.StatusHistoryArray ?? [] : source;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status history`);
  return rows;
}

/** A row that carries something, as the page keeps them: the empty row of an unknown number does not. */
const filled = (row: Record<string, unknown>): boolean =>
  [row.STATUS_CODE, row.SHORT_DESCRIPTION, row.STATUS_DESCRIPTION, row.CHANGED].some((value) => text(value, 200) !== '');

/** The status history newest first, without the rows the page hides or the back office's, each kept once. */
function historyOf(rows: unknown[]): CarrierEvent[] {
  const seen = new Set<string>();
  const dated: { event: CarrierEvent; at: number; index: number }[] = [];
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
    if (!filled(row)) return;
    const code = text(row.STATUS_CODE, 40).toUpperCase();
    if (HIDDEN_CODES.has(code) || BACK_OFFICE_CODES.has(code)) return;
    const description = text(row.STATUS_DESCRIPTION, 200) || text(row.SHORT_DESCRIPTION, 200) || code;
    const when = instantOf(row.CHANGED);
    if (!description || !when) throw new SchemaError(PROVIDER, `${PROVIDER} returned a status without its code or time`);
    const key = JSON.stringify([when.timestamp, code, description]);
    if (seen.has(key)) return;
    seen.add(key);
    const place = [text(row.CITY, 60), text(row.PROVINCE, 20)].filter(Boolean).join(', ') || text(row.LOCATION, 120);
    const mapped = code ? magnumStage(code) : null;
    const gap = code !== '' && statusMap.gaps.some((entry) => entry.code === code);
    const worded = mapped ?? (gap ? null : classifyWording(description, 'in_transit'));
    const staged = worded && worded.source !== 'none' ? worded : null;
    const event: CarrierEvent = { time: when.iso, description, ...(place ? { location: place } : {}), ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    dated.push({ event, at: when.timestamp, index });
  });
  // Newest first; rows at the same time keep the reply's order, the later one first.
  return dated.sort((a, b) => b.at - a.at || b.index - a.index).map(({ event }) => event);
}

/** The scheduled delivery, `Deliver_by` to `Deliver_by_end`, as days. */
function estimateOf(header: Record<string, unknown>): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const from = dayOf(header.Deliver_by);
  const to = dayOf(header.Deliver_by_end);
  const last = to && (!from || to >= from) ? to : from;
  if (!last) return { expected_delivery: null };
  return { expected_delivery: last, ...(from && from < last ? { expected_delivery_from: from } : {}) };
}

/** The quick track's reply for one freight bill, bound to the whole number asked. */
export function parseMagnumReply(body: string, raw: string): CarrierResult {
  const number = normalizeMagnumNumber(raw);
  const payload = unpack(parseJson(body));
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.ErrorResponse !== undefined || payload.error !== undefined || payload.status === 'error') refusal(payload);

  let orders = payload.OrderRetrievalResponse;
  if (isRecord(orders) && orders.OrderRetrievalRS !== undefined) orders = orders.OrderRetrievalRS;
  const list = Array.isArray(orders) ? orders : isRecord(orders) ? [orders] : null;
  if (!list || list.length > MAX_BILLS) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without its bills`);
  if (!list.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without a bill`);
  const bills = list.map((order) => {
    if (!isRecord(order) || !isRecord(order.HeaderInfo)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a bill without its header`);
    const header = order.HeaderInfo;
    return { header, bill: billOf(header.Bill_Number), rows: rowsOf(order, header) };
  });
  for (const { bill, rows } of bills) {
    if (!bill && rows.some((row) => !isRecord(row) || filled(row))) throw new SchemaError(PROVIDER, `${PROVIDER} returned a history without its bill`);
  }
  // An unknown number: headers with every field empty and no status.
  if (bills.every(({ bill }) => !bill)) throw new NotFoundError(PROVIDER);
  const own = bills.filter(({ bill }) => bill === number);
  if (own.length > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} found several bills for the number`, { reason: 'several_parcels' });
  if (!own.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another bill`);
  const { header, rows } = own[0]!;

  const events = historyOf(rows);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the bill without a status`, { reason: 'listed' });
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const newest = events[0]!;
  const delivery = stage === 'delivered' ? instantOf(header.Actual_Delivery) : null;
  const destination = text(header.Destination, 40);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    ...(stage && FINAL.has(stage) ? { expected_delivery: null } : estimateOf(header)),
    delivered_at: delivery?.iso ?? null,
    weight_kg: weightKg(header.Total_Weight_LBS),
    ...(destination ? { receiver_address: destination } : {}),
    events,
  };
}
