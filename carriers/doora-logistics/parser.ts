/**
 * Doora Logistics' LMS tracker, `lms.doora.co.kr/script/users/tracking.php?mode=search&search_no=<number>`, which
 * answers a page drawn on the server for a house waybill or a reference. The page repeats the number in its search box
 * (`search_no`) and lists the scans in a table (`No.`, `Date`, `Time`, `Area`, `Status`, `Status(KOR)`, `Remarks`), oldest
 * first, one row (`tr1`, `tr2`, ...) each, with each row's remark in a hidden row of its own (`remark_1`, ...). The
 * page's script draws a row in red when its `change_tr_color` flag is 1, as its staff tools mark a deleted scan. For a
 * number the LMS does not hold the table has the single row "Unregistered or Incorrect Tracking Number".
 *
 * EFS Asia's tracker runs the same LMS script, so the reading takes the provider's name. The masked shipper and
 * consignee names above the table are read, with the weight and the signatory a remark gives and the delivery partner
 * the page's `showHandedOverInfo` call names; the remarks' towns and the partner's phone are not.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';

export const PROVIDER = 'Doora Logistics';
export const DOORA_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The search box takes a house waybill or a reference of up to 20 characters; the public waybill is DR and ten digits.
// Taken here as 5 to 20 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,20}$/;
// The table's only row for a number the LMS does not hold.
const NOT_FOUND = /Unregistered or Incorrect Tracking Number/i;
// A PHP or database failure printed in place of the page.
const FAILURE = /<b>(?:Fatal error|Parse error)<\/b>|SQLSTATE\[/i;
// "2017.05.11", or with hyphens or slashes.
const DAY = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/;
// "10:41", with seconds or without; an empty cell or a dash is a day without a time.
const CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const NO_TIME = /^-?$/;

// Statuses the shared wording rules miss, as the page words them in English: the booking before the parcel is
// handed over (배송 예약, its remark "Shipment info. registered"), the departure (출항) and the destination's data
// handling (데이터 처리).
const STAGES: ReadonlyMap<string, Stage> = new Map([
  ['SHIPPING SCHEDULED', 'registered'],
  ['ONBOARD', 'in_transit'],
  ['DATA HANDLING', 'in_transit'],
]);
const STATUS_MAP: CarrierStatusMap = { stage: (_code, wording) => STAGES.get(wording.toUpperCase()), gaps: [] };

// The last statement of the page: the partner's site, name and phone, then the parcel's number there.
const HANDED_OVER = /<script\b[^>]*>\s*showHandedOverInfo\(\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'[^']*'\s*,\s*'([^']*)'/i;
// Partners the page names by a short name that is not in the catalog's own names.
const PARTNERS: ReadonlyMap<string, string> = new Map([['RAF', 'raf-ph']]);
// "Act. wgt 2.11 kg", the weight measured at the pickup.
const WEIGHT = /^Act\. wgt (\d{1,4}(?:\.\d{1,3})?) kg$/i;
const SIGNED = /^Signed by (.*\p{L}.*)$/iu;

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Doora number, upper case and without spaces. */
export function normalizeDooraNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 20 letters, digits and hyphens`);
  return number;
}

/** A status's stage: the LMS's own wording first, then the shared rules. */
export function lmsStage(wording: string): { stage: Stage; source: string } | undefined {
  const own = STAGES.get(wording.toUpperCase());
  if (own) return { stage: own, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? undefined : { stage: worded.stage, source: worded.source };
}

const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]*))`, 'i').exec(tag)?.slice(1).find((value) => value !== undefined);

const cellsOf = (row: string, tag: 'td' | 'th'): string[] =>
  [...row.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)(?=<\\/${tag}>|<t[dhr]\\b|$)`, 'gi'))].map((cell) => textFromHtml(cell[1], 300));

/** The value beside a label above the scan table, such as the masked consignee's name; '' without a letter. */
function named(body: string, label: string): string {
  const cell = new RegExp(`<th\\b[^>]*>\\s*${label}:\\s*</th>\\s*<td\\b[^>]*>([\\s\\S]*?)</td>`, 'i').exec(body)?.[1];
  const value = textFromHtml(cell ?? '', 120);
  return /\p{L}/u.test(value) ? value : '';
}

/** The carrier the parcel was handed to, when the catalog knows it, and its number there when it has one of its own. */
function handedOver(body: string, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const [, , name = '', given = ''] = HANDED_OVER.exec(body) ?? [];
  const partner = textFromHtml(name, 60);
  const carrier = PARTNERS.get(partner.toUpperCase()) ?? (partner ? carrierIdFromName(partner) : undefined);
  const reference = squeeze(textFromHtml(given, 64)).replace(/-/g, '');
  return { ...(carrier ? { delivery_carrier: carrier } : {}),
    ...(/^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/.test(reference) && reference !== number.replace(/-/g, '') ? { delivery_tracking_number: reference } : {}) };
}

/** A row's wall clock: its day, and its time when it has one. */
function wallClock(provider: string, date: string, time: string): string {
  const day = DAY.exec(date);
  const iso = day ? calendarDay(Number(day[1]), Number(day[2]), Number(day[3])) : null;
  if (!iso) throw new SchemaError(provider, `${provider} returned an invalid row date`);
  if (NO_TIME.test(time)) return iso;
  const clock = CLOCK.exec(time);
  const [hour, minute, second] = [Number(clock?.[1]), Number(clock?.[2]), Number(clock?.[3] ?? 0)];
  if (!clock || hour > 23 || minute > 59 || second > 59) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  return `${iso}T${String(hour).padStart(2, '0')}:${clock[2]}:${String(second).padStart(2, '0')}`;
}

/**
 * The LMS tracker's page for one number, already in its tracker's form: the scans newest first, on their wall clocks.
 * The provider names the tracker in errors.
 */
export function parseLmsTrackingPage(body: string, number: string, provider: string): CarrierResult {
  if (FAILURE.test(body)) throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  const box = /<input\b[^>]*\bid\s*=\s*["']?search_no\b[^>]*>/i.exec(body)?.[0];
  if (!box) throw new SchemaError(provider, `${provider} returned a page that is not its tracker`);
  // The box repeats the number the page answered for.
  if (squeeze(textFromHtml(attribute(box, 'value') ?? '', 64)) !== number) {
    throw new IndeterminateError(provider, `${provider} answered for another number`);
  }
  const header = /<th\b[^>]*>\s*Status\s*\(KOR\)\s*<\/th>/i.exec(body);
  if (!header) throw new SchemaError(provider, `${provider} returned a page without its scan table`);
  const start = body.lastIndexOf('<tr', header.index);
  const end = body.indexOf('</table>', header.index);
  const table = body.slice(start < 0 ? header.index : start, end < 0 ? undefined : end);
  const rows = table.split(/(?=<tr\b)/i).filter((row) => /^<tr\b/i.test(row));
  const headers = cellsOf(rows[0] ?? '', 'th');
  const column = (name: string) => headers.findIndex((cell) => cell.toLowerCase() === name.toLowerCase());
  const [dateColumn, timeColumn, areaColumn, statusColumn, koreanColumn, remarkColumn] = ['Date', 'Time', 'Area', 'Status', 'Status(KOR)', 'Remarks'].map(column);
  if ([dateColumn, timeColumn, statusColumn].some((index) => index! < 0)) throw new SchemaError(provider, `${provider} changed its scan table`);
  const scans = rows.slice(1).filter((row) => /^tr\d+$/i.test(attribute(/^<tr\b[^>]*>/i.exec(row)![0], 'id') ?? ''));
  if (scans.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned too many rows`);
  if (!scans.length) {
    if (NOT_FOUND.test(table)) throw new NotFoundError(provider, `${provider} has no parcel under this number`);
    throw new SchemaError(provider, `${provider} returned a scan table without rows or its not-found answer`);
  }

  // Doora's install keeps a row's remark in a hidden row, `remark_1` for `tr1`; EFS's in the row's own last cell.
  const idOf = (row: string) => attribute(/^<tr\b[^>]*>/i.exec(row)![0], 'id') ?? '';
  const hidden = new Map(rows.filter((row) => /^remark_\d+$/i.test(idOf(row))).map((row) => [idOf(row).slice(7), cellsOf(row, 'td')[0] ?? '']));
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let weight: number | undefined, signer: string | undefined;
  for (const row of scans) {
    // The page draws a flagged row in red, as its staff tools mark a deleted scan.
    const flag = /<input\b[^>]*\bname\s*=\s*["']?change_tr_(?:color|val)\b[^>]*>/i.exec(row)?.[0];
    const flagged = flag ? attribute(flag, 'value')?.trim() ?? '' : '';
    if (flagged !== '' && Number(flagged) === 1) continue;
    const cells = cellsOf(row, 'td');
    if (cells.length < headers.length) throw new SchemaError(provider, `${provider} returned an invalid row`);
    const english = cells[statusColumn!]!;
    const description = english || (koreanColumn! >= 0 ? cells[koreanColumn!]! : '');
    if (!description) continue;
    const local = wallClock(provider, cells[dateColumn!]!, cells[timeColumn!]!);
    const area = areaColumn! >= 0 ? cells[areaColumn!]! : '';
    const location = area === '-' ? '' : area;
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = lmsStage(description);
    const remark = hidden.get(idOf(row).slice(2)) ?? (remarkColumn! >= 0 ? cells[remarkColumn!]! : '');
    weight = Number(WEIGHT.exec(remark)?.[1]) || weight;
    if (stage?.stage === 'delivered') signer = SIGNED.exec(remark)?.[1] ?? signer;
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(provider, undefined, { reason: 'listed' });
  // The page lists the scans oldest first.
  events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const sender = named(body, 'Shipper name'), recipient = named(body, 'Consignee name');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(stage === 'delivered' && signer ? { signed_by: signer } : {}),
    ...(weight ? { weight_kg: weight } : {}),
    ...handedOver(body, number),
    events,
  };
}

/** Doora's LMS page for one number. */
export function parseDooraReply(body: string, raw: string): CarrierResult {
  return parseLmsTrackingPage(body, normalizeDooraNumber(raw), PROVIDER);
}
