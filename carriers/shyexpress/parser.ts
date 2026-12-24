/**
 * ShyExpress's tracker at tms.shyexpress.com. Its page, `/service/track/list?waybillNum=<number>`, posts the
 * numbers as a form field (`waybillNums`) to `/service/track`, which answers `status` "success" and one entry
 * per waybill it holds: the order (its waybill, transfer and channel, its state code) and its rows. A number it
 * does not hold gets no entry.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'ShyExpress';
// A waybill's reply is a few kilobytes.
export const SHYEXPRESS_MAX_BYTES = 256 * 1024;
const MAX_ENTRIES = 20;
const MAX_ROWS = 300;
// A waybill or transfer number: 4 to 40 letters, digits, hyphens and underscores, with a digit.
const NUMBER = /^(?=[A-Z_-]*\d)[A-Z0-9_-]{4,40}$/;
// "2026-02-07 11:25:33", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/** No wording of ShyExpress's own: its rows are staged by the shared wording rules, and a row they do not read has no stage. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/**
 * The order's state code as the tracker's page names it: 10 not sent (未发送), 11 sent (已发送), 1 in transit
 * (转运中), 21 out for delivery (配送中), 22 awaiting collection (待取), 2 completed (已完成), 41 to 45 a parcel,
 * handling, transit, customs or delivery exception, 50 returned (退件), 60 destroyed (销毁), 70 lost (丢件).
 */
export function shyExpressState(code: unknown): Stage | undefined {
  switch (code) {
    case 10: case 11: return 'registered';
    case 1: return 'in_transit';
    case 21: return 'out_for_delivery';
    case 22: return 'ready_for_pickup';
    case 2: return 'delivered';
    case 41: case 42: case 43: case 45: case 60: case 70: return 'exception';
    case 44: return 'customs';
    case 50: return 'returned';
    default: return undefined;
  }
}

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A ShyExpress waybill or transfer number, upper case and without spaces. */
export function normalizeShyExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits, hyphens and underscores`);
  return number;
}

/** A row's time: an instant when the tracker gives epoch milliseconds, else the wall clock it writes. */
function rowTime(value: unknown): { time: string } | { local_time: string } {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    return { time: new Date(value).toISOString().replace('.000Z', 'Z') };
  }
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0)));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return { local_time: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` };
}

/**
 * The reply for one number. The entry that names it by its waybill (`waybillNum`) or transfer
 * (`transferNum`) number is read; its rows give a time, a place (`standardLocation`, else `location`) and
 * words (`standardInfo`, else `info`). Rows are staged by the shared wording rules, then by the order's
 * state when none is read; a completed or returned state is kept over a row's wording. The channel, the
 * destination country and the transfer number are read under the headings of the page's table.
 */
export function parseShyExpressReply(body: string, raw: string): CarrierResult {
  const number = normalizeShyExpressNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(payload) || typeof payload.status !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.status !== 'success') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(payload.data) || payload.data.length > MAX_ENTRIES) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!payload.data.length) throw new NotFoundError(PROVIDER);
  const entries = payload.data.map((entry) => {
    if (!isRecord(entry) || !isRecord(entry.order)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill`);
    return { order: entry.order, tracks: entry.tracks ?? [],
      numbers: [entry.order.waybillNum, entry.order.transferNum].map((value) => squeeze(text(value, 64))) };
  });
  const held = entries.find(({ numbers }) => numbers.includes(number));
  if (!held) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (!Array.isArray(held.tracks) || held.tracks.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);

  const seen = new Set<string>();
  const timed: { at: string; event: CarrierEvent }[] = [];
  for (const row of held.tracks) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    // The page skips a row without a time.
    if (row.time === null || row.time === undefined) continue;
    const when = rowTime(row.time);
    const description = text(row.standardInfo, 300) || text(row.info, 300);
    const location = text(row.standardLocation, 120) || text(row.location, 120);
    if (!description) continue;
    const at = 'time' in when ? when.time : when.local_time;
    const key = JSON.stringify([at, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    timed.push({ at, event: { ...when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!timed.length) throw new NoHistoryError(PROVIDER);

  const events = timed.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const fromRows = lead?.stage as Stage | undefined;
  const state = shyExpressState(held.order.status);
  const terminal = state === 'delivered' || state === 'returned';
  const stage = terminal ? state : fromRows ?? state;
  const source = !terminal && fromRows ? lead!.stage_source ?? 'carrier_map' : 'carrier_map';
  const delivered = stage === 'delivered' && fromRows === 'delivered' ? lead : undefined;
  const [waybill, transfer] = held.numbers as [string, string];
  // The page's columns: 运输渠道 (channel), 目的国家 (destination country) and 转单号 (transfer number).
  const channel = text(held.order.expressModelCode, 80);
  const destination = text(held.order.des, 80);
  const country = countryCode(destination);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(delivered?.time ? { delivered_at: delivered.time } : {}),
    ...(waybill && waybill !== number && NUMBER.test(waybill) ? { canonical_tracking_number: waybill } : {}),
    ...(transfer !== number && transfer !== waybill && NUMBER.test(transfer) ? { delivery_tracking_number: transfer } : {}),
    ...(country ? { destination_country: country } : /\p{L}{2}/u.test(destination) ? { destination_country_name: destination } : {}),
    ...(/\p{L}{2}/u.test(channel) ? { service_name: channel } : {}),
    events,
  };
}
