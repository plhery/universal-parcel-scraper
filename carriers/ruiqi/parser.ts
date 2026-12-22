/**
 * Ruiqi Logistics' tracking bar on ruiqiexpress.com. It asks `trackapi.ruiqiexpress.com/api/hualei/track?documentCode=<number>`,
 * the firm's JSON relay of its Hualei (华磊) tracking page, which answers `{Success, DocumentCode, Found, Waybills}`. Each
 * waybill is one block of the page: its columns (`ReferenceNo`, `TrackingNo`, `Destination`, `LocalTime`, `LatestStatus`,
 * `Recipient`) and its rows (`Tracks`: `Date`, `Location`, `Record`). For a number it holds nothing for, the Hualei page
 * shows one block that echoes the number as its reference, without the tracking number column. The relay now answers
 * that with `Found` false, no waybill and a `Message` saying the number has no tracking; it used to pass the block on,
 * with the status's "/" as `LocalTime`. Only the rows are read; the destination, the status column and the recipient
 * are not.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { hualeiPlace, hualeiShownPlace, hualeiShownWording, hualeiSignatory, hualeiWording } from '../gzyl/text.js';

export const PROVIDER = 'Ruiqi Logistics';
export const RUIQI_MAX_BYTES = 512 * 1024;
const MAX_WAYBILLS = 20;
const MAX_ROWS = 300;
// The Hualei page looks an order up by 6 to 40 letters, digits and dashes.
const NUMBER = /^(?=.{6,40}$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
// Ruiqi's own numbers, as the tracking bar's script checks them.
const OWN = /^RQ(?:US|GB|DE|Y2|VK|AC)\d{12}$/;
// "2026-11-30 14:05:00", or with slashes or a T; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?$/;
// The platform's clock. Hualei tenants write whole timelines ahead: a row dated after the lookup on it is a step written
// ahead, not a scan. Ruiqi's lines end in the United Kingdom, Germany and the United States, whose clocks are behind it.
const PLATFORM_ZONE = 'Asia/Shanghai';
// The relay reads the page, which is UTF-8: a question mark in a row is one, not a letter or space GBK lost.
const TEXT = { lostLetters: true } as const;
// The relay's message for a number the page holds nothing for: "no tracking was found for this number".
const UNKNOWN_NUMBER = /^未查询到该单号的轨迹信息[。！!]?$/u;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

type Waybill = Record<string, unknown>;

const identity = (value: string) => value.toUpperCase().replace(/[\s-]+/g, '');
const pad = (value: string) => value.padStart(2, '0');

/** A field the relay writes as text, or nothing; anything else is a changed reply. */
function field(record: Record<string, unknown>, key: string, max: number): string {
  const value = record[key];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${key}`);
  return clean(value, max);
}

/** A number the tracker can be asked for, upper case and without spaces. */
export function normalizeRuiqiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} looks parcels up by 6 to 40 letters, digits and dashes`);
  return number;
}

/** A row's wall clock. The page writes no zone, and a partner abroad writes rows on its own clock. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
}

function rowsOf(waybill: Waybill): unknown[] {
  const rows = waybill.Tracks ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  return rows;
}

/** The page's block for a number it holds nothing for: the number as reference, and nothing else. */
function isUnknown(waybill: Waybill, number: string): boolean {
  const blank = (value: string) => value === '' || value === '/';
  return identity(field(waybill, 'ReferenceNo', 64)) === identity(number) && !field(waybill, 'TrackingNo', 64)
    && !field(waybill, 'Destination', 64) && blank(field(waybill, 'LocalTime', 40)) && blank(field(waybill, 'LatestStatus', 500))
    && !rowsOf(waybill).length;
}

/** The waybill that answers the number. */
function boundWaybill(waybills: readonly Waybill[], number: string): Waybill {
  const holds = (waybill: Waybill) => ['ReferenceNo', 'TrackingNo'].some((key) => identity(field(waybill, key, 64)) === identity(number));
  const bound = waybills.filter(holds);
  // Once the delivery carrier's number takes the tracking number column, the page still finds an order by Ruiqi's own
  // number but shows it in no column: a lone block with rows then answers it, unless its tracking number is another
  // of Ruiqi's own.
  const lone = waybills.length === 1 ? waybills[0]! : undefined;
  if (!bound.length && lone && OWN.test(number) && rowsOf(lone).length && !OWN.test(identity(field(lone, 'TrackingNo', 64)))) return lone;
  if (bound.length !== 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not show the number as one shipment`);
  return bound[0]!;
}

/**
 * The relay's reply for one number: the waybill's rows newest first, on their wall clocks. A row is staged and
 * compared by its wording and place without the postcode and the signatory they can name, and shown with them.
 */
export function parseRuiqiReply(body: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeRuiqiNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, '').trim());
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || typeof reply.Success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.Success) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (identity(typeof reply.DocumentCode === 'string' ? reply.DocumentCode : '') !== identity(number)) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  if (!Array.isArray(reply.Waybills) || reply.Waybills.length > MAX_WAYBILLS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The relay now reads the page's block for an unknown number itself: it answers Found false, no waybill and its
  // message that the number has no tracking. Another empty answer is the relay failing to read the page.
  if (reply.Found === false && !reply.Waybills.length && typeof reply.Message === 'string' && UNKNOWN_NUMBER.test(reply.Message.trim())) {
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  }
  if (reply.Found !== true || !reply.Waybills.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not show the number`);
  const waybills = (reply.Waybills as unknown[]).map((waybill) => {
    if (!isRecord(waybill)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill`);
    return waybill;
  });
  if (waybills.length === 1 && isUnknown(waybills[0]!, number)) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  const rows = rowsOf(boundWaybill(waybills, number));

  const seen = new Set<string>();
  const ahead = new Set<string>();
  const kept: { event: CarrierEvent; index: number; signer: string }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    // The page skips a row without a date.
    const date = field(row, 'Date', 40);
    if (!date) continue;
    const local = wallClock(date);
    const at = field(row, 'Location', 200);
    const record = field(row, 'Record', 500);
    const wording = hualeiWording(record, at, TEXT);
    const place = hualeiPlace(at, TEXT);
    const description = wording || place;
    if (!description) continue;
    if (isoTime(local, PLATFORM_ZONE)!.timestamp > readAt) {
      ahead.add(local);
      continue;
    }
    const location = wording ? place : '';
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    const shownPlace = hualeiShownPlace(at, TEXT);
    kept.push({ index: kept.length, signer: hualeiSignatory(record, TEXT), event: { local_time: local,
      description: wording ? hualeiShownWording(record, at, TEXT) : shownPlace, ...(wording && shownPlace ? { location: shownPlace } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  const writtenAhead = [...ahead].sort();
  if (!kept.length) {
    throw new NoHistoryError(PROVIDER, undefined, writtenAhead.length ? { reason: 'written_ahead', writtenAhead } : { reason: 'listed' });
  }
  // Newest first; rows of one minute keep the order the page lists them in.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? kept.find((row) => row.signer)?.signer : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(signer ? { signed_by: signer } : {}),
    events,
    ...(writtenAhead.length ? { written_ahead: writtenAhead } : {}),
  };
}
