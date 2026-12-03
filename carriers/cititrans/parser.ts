/**
 * Cititrans's tracking page on cititrans.com. Its e-commerce parcel tab posts `{"nos": [{"waybillNo": <number>}]}` to
 * `/dcat/trkOrderShow/getOrderTrackingOms`, which answers `{code, message, data}`. The page draws each entry of `data`:
 * its waybill (`waybillNo`), the client's order number (`customerNo`), where it ships from and to (`from_address_en`,
 * `to_address_en`) and its rows (`track`: `tracking_date`, `tracking_gmt`, `tracking_detail_en`, `tracking_detail_cn`),
 * sorted newest first by the date read with its zone. A number the service does not hold leaves `data` empty. The
 * order number and the places it ships from and to are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime, EXPLICIT_OFFSET_PATTERN } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Cititrans';
export const CITITRANS_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page takes numbers separated by commas or spaces; taken here as one number of 5 to 40 letters, digits and
// hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-02 05:40:00", or with a T, without seconds or with a fraction.
const WALL_CLOCK = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/;
// A row's zone as an offset: "+08:00", "+0800", "+8", "GMT+8" or "UTC+03:00"; "GMT", "UTC" or "Z" alone is UTC.
const ZONE = /^(?:(?:GMT|UTC)\s*)?([+-])(\d{1,2})(?::?(\d{2}))?$/i;
const UTC = /^(?:GMT|UTC|Z)$/i;
// The fields the page reads that name the parcel.
const NAMES = ['waybillNo', 'customerNo'];
// No wording of Cititrans's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A Cititrans number, upper case and without spaces. */
export function normalizeCititransNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** The offset a row's zone states, as `+08:00`, or null when it states none the adapter can read. */
function offsetOf(zone: string): string | null {
  if (UTC.test(zone)) return '+00:00';
  const match = ZONE.exec(zone);
  if (!match || Number(match[2]) > 14 || Number(match[3] ?? 0) > 59) return null;
  return `${match[1]}${pad(match[2]!)}:${match[3] ?? '00'}`;
}

/**
 * A row's clock: an instant when its date or zone states an offset, else its wall clock as the page shows it. A zone
 * the adapter cannot read leaves the wall clock.
 */
function clockOf(date: unknown, zone: unknown): { time: string; at: number } | { local_time: string; at: number } {
  const raw = text(date, 40);
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const time = explicitOffsetTime(raw.replace(' ', 'T'));
    if (time) return { time: time.iso, at: time.timestamp };
  }
  const match = WALL_CLOCK.exec(raw);
  const local = match ? `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}` : '';
  const at = Date.parse(`${local}Z`);
  if (!match || Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  const offset = offsetOf(text(zone, 20));
  const time = offset ? explicitOffsetTime(`${local}${offset}`) : null;
  return time ? { time: time.iso, at: time.timestamp } : { local_time: local, at };
}

/** The service's reply for one number: the parcel's rows newest first. */
export function parseCititransReply(body: string, raw: string): CarrierResult {
  const number = normalizeCititransNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('code' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (String(reply.code) !== '200') throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  // The page shows nothing for a missing list too, but only an empty one is the answer for an unknown number.
  if (reply.data === null || reply.data === undefined) throw new IndeterminateError(PROVIDER, `${PROVIDER} returned no list`);
  if (!Array.isArray(reply.data) || reply.data.length > 20) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.data.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  if (!reply.data.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid entry`);
  const entries = reply.data as Record<string, unknown>[];
  // The entry that names the number asked, else the only entry when it names none.
  const named = (entry: Record<string, unknown>) => NAMES.map((key) => squeeze(text(entry[key], 64))).filter(Boolean);
  const parcel = entries.find((entry) => named(entry).includes(number))
    ?? (entries.length === 1 && !named(entries[0]!).length ? entries[0] : undefined);
  if (!parcel) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = parcel.track ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.tracking_detail_en, 500) || text(row.tracking_detail_cn, 500);
    if (!description) continue;
    const { at, ...clock } = clockOf(row.tracking_date, row.tracking_gmt);
    const key = JSON.stringify([clock, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ at, index: kept.length, event: { ...clock, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first, as the page sorts them; rows of one minute keep the order the reply gives.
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
    events,
  };
}
