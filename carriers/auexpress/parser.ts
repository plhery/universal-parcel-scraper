/**
 * AuExpress's tracking page on auexpress.com. The page at `/tracking?OrderId=<number>` asks
 * `aueapi.aws-api-gateway.auexpress.cn/api/ShipmentOrderTrack/EN?OrderId=<number>` (without `/EN` in Chinese), which
 * answers one shipment: `Code`, 0 when the page draws it; its order number (`OrderId`), departure date, origin,
 * destination, weight, ID upload, service, transfer number (`TransferOrderId`) and duration; and its rows (`TrackList`:
 * `StatusTime`, `Location`, `StatusDetail`, which the page draws as HTML when it is a link), newest first. The rows, the
 * service, the domestic courier (`TransferVendor`) with its number, the origin's country and the destination are read.
 * China Post's rows follow the firm's own, and their sentences name the courier, the signer and the pickup point.
 *
 * The service answers a number it does not hold in one of two ways, by the number's layout. Twelve digits, or two
 * letters and eleven digits, get HTTP 400 with `Code` 1, no rows and the warning "Shipment Order does not exist.".
 * Others, such as two letters and ten digits, get `Code` 0, an empty `OrderId` and one row on the service's clock,
 * "Order does not exist" (运单不存在 in Chinese), which the page draws as the shipment's only row.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'AuExpress';
export const AUEXPRESS_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page splits its field on spaces, commas and semicolons into up to 19 numbers; taken here as one number of 5 to
// 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a T; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?$/;
// The warning on the HTTP 400 answer to a number the firm does not hold.
const MISSING_ORDER = /^Shipment Order does not exist\.?$/i;
// The only row of the other answer to a number it does not hold, in English and Chinese.
const MISSING_ROW = /^(?:Order does not exist\.?|运单不存在。?)$/i;
// A row the page draws as HTML, as its script tests it.
const LINK = /^<a.*http/i;
// A town in mainland China, as "广东省-珠海市" names it.
const CHINA = /^\p{Script=Han}{2,}(?:省|市|自治区)-/u;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');
/** A row's text as the page shows it: a link's text, or the text itself. */
const detail = (value: unknown) => (typeof value === 'string' && LINK.test(value) ? textFromHtml(value, 500) : text(value, 500));

/** An AuExpress number, upper case and without spaces. */
export function normalizeAuExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The service writes no zone, and the firm scans parcels in Australia and China. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
}

/**
 * The service's reply for one number, with the HTTP status it came with: the shipment's rows newest first, on their
 * wall clocks.
 */
export function parseAuExpressReply(body: string, raw: string, status = 200): CarrierResult {
  const number = normalizeAuExpressNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || typeof reply.Code !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const rows = reply.TrackList ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  // A reply that names a shipment must name the number asked: as its order number or its transfer number.
  const names = [reply.OrderId, reply.TransferOrderId, reply.Reference].map((value) => squeeze(text(value, 64))).filter(Boolean);
  if (names.length && !names.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (reply.Code !== 0) {
    if (!rows.length && MISSING_ORDER.test(text(reply.Warning, 200))) {
      throw new NotFoundError(PROVIDER, `${PROVIDER} has no shipment order under this number`);
    }
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (status !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered with HTTP ${status}`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = detail(row.StatusDetail);
    if (!description) continue;
    const local = wallClock(row.StatusTime);
    const location = text(row.Location, 120);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, event: { local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (kept.length && kept.every(({ event }) => MISSING_ROW.test(event.description!))) {
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no order under this number`);
  }
  // The answer to a number the firm does not hold names no shipment: a reply that names none is not taken as found.
  if (!names.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without naming a shipment`);
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first, as the page sorts them; rows of one minute keep the order the reply gives.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  // The page's "Service Type" and its "Courier Number", the parcel's number at the domestic courier.
  const service = text(reply.ShipmentMethod, 80);
  const transfer = squeeze(text(reply.TransferOrderId, 64));
  const onward = NUMBER.test(transfer) && transfer !== number && transfer !== squeeze(text(reply.OrderId, 64)) ? transfer : '';
  const destination = text(reply.Destination, 120);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    // The page writes "Australia" after every origin.
    ...(text(reply.Origin, 80) ? { origin_country: 'AU' } : {}),
    ...(/\p{L}{2}/u.test(service) ? { service_name: service } : {}),
    ...(/\p{L}{2}/u.test(destination) ? { receiver_address: destination } : {}),
    ...(CHINA.test(destination) ? { destination_country: 'CN' } : {}),
    ...(onward ? { delivery_tracking_number: onward } : {}),
    ...(onward && text(reply.TransferVendor, 40) === '中国邮政' ? { delivery_carrier: 'china-post' } : {}),
    ...relayedFields(events, stage),
    events,
  };
}
