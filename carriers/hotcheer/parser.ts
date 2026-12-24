/**
 * 昊琪运通's tracker, its tenant of the qzlinks TMS at `hotcheer.qzlinks.com/web/tms/track`. The page posts
 * `{"trackNumbers": "<number>"}` to `/tms/api/getTrackInfo`, which answers `{code, message, data}` with one entry per
 * number asked. An entry the system holds carries its order (`orderNo`), its onward number (`trackingNumber`), the
 * rows in `data` newest first (`localDate`, `info`, `location`) and the onward parcels in `subTracking`, beside the
 * recipient's country (`country`, 收件国家) and postcode (`recipientZipCode`, 收件邮编); one it does not hold carries the number asked (`searchNo`) alone.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { chineseCountryCode } from '../linhan/countries.js';

export const PROVIDER = 'Hotcheer International Freight';
export const HOTCHEER_MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 20;
const MAX_ROWS = 300;
// The page splits several numbers on commas and line breaks; taken here as one of 5 to 40 letters, digits and hyphens
// with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-12 15:20:00", or with slashes or a T; seconds and a fraction optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
// Four to six digits standing alone in a place are a postcode, which is not kept.
const POSTCODE_RUN = /(^|[^\p{L}\p{N}])\d{4,6}(?![\p{L}\p{N}])/gu;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A 昊琪运通 number, upper case and without spaces. */
export function normalizeHotcheerNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock; the reply gives no zone. */
function clock(value: unknown): string {
  const match = CLOCK.exec(text(value, 48));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
}

/** A row's place without postcodes. */
function place(value: unknown): string {
  return text(value, 160).replace(POSTCODE_RUN, '$1').replace(/\s*,\s*(?=,|$)/gu, '').replace(/^[\s,]+|[\s,]+$/gu, '').replace(/\s{2,}/gu, ' ');
}

/** The rows the page draws for an entry: its own, or those of the onward parcel that carries its onward number. */
function entryRows(entry: Record<string, unknown>): unknown {
  const own = entry.data;
  if (Array.isArray(own) && own.length) return own;
  const onward = squeeze(text(entry.trackingNumber, 64));
  const subs = entry.subTracking;
  if (onward && Array.isArray(subs)) {
    const same: unknown = (subs as unknown[]).find((sub) => isRecord(sub) && squeeze(text(sub.trackingNumber, 64)) === onward);
    if (isRecord(same) && same.data !== undefined && same.data !== null) return same.data;
  }
  return own ?? [];
}

/** The tracker's reply for one number: the entry's rows newest first, on their wall clocks. */
export function parseHotcheerReply(body: string, raw: string): CarrierResult {
  const number = normalizeHotcheerNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('code' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (Number(reply.code) !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  const entries = reply.data;
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES || !entries.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid entries`);
  }
  // Each entry is headed with the number asked; only the one for this number is read.
  const entry = entries.find((candidate) => squeeze(text(candidate.searchNo, 64)) === number);
  if (!entry) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not answer for this number`);
  // A number the system does not hold comes back with nothing but the number asked.
  if (!text(entry.orderNo, 64) && !text(entry.trackingNumber, 64)) {
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  }
  const rows = entryRows(entry);
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.info, 500);
    if (!description) continue;
    const local = clock(row.localDate);
    const location = place(row.location);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, event: { local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  // An order the system holds with no row yet: the page shows 暂无轨迹信息.
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the order the page lists them in.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  // The page heads the entry with 转单号 and this number when it is another than the one asked.
  const onward = squeeze(text(entry.trackingNumber, 64));
  const country = chineseCountryCode(text(entry.country, 80));
  const postcode = cleanScalar(entry.recipientZipCode, 20);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...(/\d/.test(postcode) ? { receiver_address: postcode } : {}),
    ...(NUMBER.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
