/**
 * BeeFast's tracking page on beefast.com.au, which TE Express's page shares. The page posts `{order_no}` with the
 * header `lang: en` to `app.teexpress.com.au/api/v1/612d907c1c2a5`, which answers `{code, msg, data}`. Only code 1 is
 * a result: `data` is one consignment or a list, each with its number (`order_no`), its status code (`status`), its
 * origin and destination areas (`from_area`, `to_area`) and its rows (`trajectory`: `status`, `time`, `problem_type`).
 * The page names each code (`statusLabels`), calls a row of code 23 with a problem type a delivery exception and puts
 * the origin area beside codes 1 and 21 and the destination area beside 23 and 3. Code 0 with "Not valid order number"
 * answers every reference the service does not hold, whatever its shape; an empty one gets code -900. The delivery's
 * row names who signed (`sign_user_name`). Street addresses, postcodes, item counts and photos are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'BeeFast';
export const BEE_FAST_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
const MAX_CONSIGNMENTS = 20;
// The page's example is two letters and six digits; taken here as 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a T; seconds and an offset optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,6})?(Z|[+-]\d{2}:?\d{2})?$/i;
// The service's answer for a reference it does not hold, in English and in Chinese.
const NOT_FOUND = /^(?:Not valid order number|无效订单号~?)$/;

// The page's names of the status codes, with the stage each gives.
const CODES: ReadonlyMap<string, { label: string; stage: Stage }> = new Map([
  ['0', { label: 'Shipment created', stage: 'registered' }],
  ['1', { label: 'Warehouse check-in', stage: 'accepted' }],
  ['21', { label: 'Loading goods', stage: 'in_transit' }],
  ['22', { label: 'In transit', stage: 'in_transit' }],
  ['23', { label: 'Goods arrived', stage: 'in_transit' }],
  ['3', { label: 'Delivered', stage: 'delivered' }],
  ['4', { label: 'Cancelled', stage: 'exception' }],
]);
const EXCEPTION = 'Delivery exception';

/** The stage of a row's code and the page's name for it; a code 23 row named a delivery exception is one. */
export function beeFastStage(code: string | null, wording: string): Stage | undefined {
  if (code === '23' && wording.toLowerCase().startsWith(EXCEPTION.toLowerCase())) return 'exception';
  return code === null ? undefined : CODES.get(code)?.stage;
}

const STATUS_MAP: CarrierStatusMap = { stage: (code, wording) => beeFastStage(code, wording), gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A BeeFast reference, upper case and without spaces. */
export function normalizeBeeFastNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} references are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's clock: an instant when it carries an offset, else its wall clock. The depots span three zones. */
function rowClock(value: unknown): { wall: string; time?: string } {
  const match = CLOCK.exec(clean(value, 40));
  const fail = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  if (!match) throw fail();
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) throw fail();
  const wall = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
  if (!match[7]) return { wall };
  const time = explicitOffsetTime(`${wall}${match[7].toUpperCase()}`)?.iso;
  if (!time) throw fail();
  return { wall, time };
}

/** The consignment the answer gives for the reference asked. */
function consignmentOf(data: unknown, number: string): Record<string, unknown> {
  const listed = Array.isArray(data) ? data as unknown[] : [data];
  if (listed.length > MAX_CONSIGNMENTS || !listed.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid consignment`);
  if (!listed.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without a consignment`);
  const named = (item: Record<string, unknown>) => squeeze(cleanScalar(item.order_no, 64));
  // The page heads each consignment with its number; one that names a number must name the reference asked.
  const match = listed.find((item) => named(item) === number) ?? (listed.length === 1 && !named(listed[0]!) ? listed[0] : undefined);
  if (!match) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another reference`);
  return match;
}

/** A row as the page draws it: its code's name and the area the page puts beside it. */
function rowOf(row: Record<string, unknown>, item: Record<string, unknown>): Omit<CarrierEvent, 'time' | 'local_time'> {
  const code = cleanScalar(row.status, 10);
  const problem = clean(row.problem_type, 200);
  if (code === '23' && problem) return { description: `${EXCEPTION}: ${problem}`, provider_code: code, stage: 'exception', stage_source: 'carrier_map' };
  const known = CODES.get(code);
  const area = code === '1' || code === '21' ? clean(item.from_area, 120) : code === '23' || code === '3' ? clean(item.to_area, 120) : '';
  return { description: known?.label ?? 'Shipment update', ...(area ? { location: area } : {}), ...(code ? { provider_code: code } : {}),
    ...(known ? { stage: known.stage, stage_source: 'carrier_map' } : {}) };
}

/** The service's answer for one reference: the consignment's rows newest first. */
export function parseBeeFastReply(body: string, raw: string): CarrierResult {
  const number = normalizeBeeFastNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('code' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const code = cleanScalar(reply.code, 10);
  if (code !== '1') {
    if (code === '0' && NOT_FOUND.test(clean(reply.msg, 200))) throw new NotFoundError(PROVIDER, `${PROVIDER} has no consignment under this reference`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  const item = consignmentOf(reply.data, number);
  const rows = item.trajectory ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; wall: string; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    // A row without a clock cannot be placed among the others.
    if (!clean(row.time, 40)) continue;
    const { wall, time } = rowClock(row.time);
    const event = rowOf(row, item);
    const key = JSON.stringify([wall, event.description, event.provider_code]);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ index: kept.length, wall, event: { ...(time ? { time } : { local_time: wall }), ...event } });
  }
  // Newest first; rows of one minute keep the order the page lists them in.
  kept.sort((a, b) => b.wall.localeCompare(a.wall) || a.index - b.index);
  const events = kept.map(({ event }) => event);

  // The page's badge names the consignment's code. A delivery exception shows only on its row.
  const status = cleanScalar(item.status, 10);
  const lead = leadingScan(events, STATUS_MAP);
  const stated = CODES.get(status);
  const stage = status === '23' && lead?.stage === 'exception' ? 'exception' : stated?.stage ?? lead?.stage as Stage | undefined;
  const town = clean(item.to_area, 120);
  const signer = stage === 'delivered'
    ? clean((rows as Record<string, unknown>[]).find((row) => cleanScalar(row.status, 10) === '3' && /\p{L}{2}/u.test(clean(row.sign_user_name, 120)))?.sign_user_name, 120) : '';
  const summary = { status: stage ? languageStageStatus(stage) : 'unknown' as const,
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    ...(town ? { receiver_address: town } : {}), ...(signer ? { signed_by: signer } : {}) };
  if (!events.length) {
    if (!stated) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    return { ...summary, last_status_text: stated.label, provider_code: status, last_update: null, expected_delivery: null, summary_only: true,
      events: [] };
  }
  const latest = events[0]!;
  return {
    ...summary,
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time! }),
    expected_delivery: null,
    events,
  };
}
