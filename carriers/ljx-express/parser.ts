/**
 * LJX Express's tracking page on ljxex.com. The page posts `{waybillNos: [numbers]}` to
 * `api.ljxex.com/logistics/customer/open/track`, which answers `{code, data, message}` with an entry per number. The
 * page draws each entry's `waybillNo`, origin and destination countries (`startCountryName`, `countryName`) and rows
 * (`tracking`: `occurTime`, `message`), and files the entry under a tab by its `trackingStatus`: 20 cannot be found,
 * 0, 10 and 30 in transit, 40 in transit too long, 50 may be in trouble, 60 waiting for collection, 61 delivered and
 * 62 not delivered. A number the firm does not hold gets an entry with status 20, no rows and no countries.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'LJX Express';
export const LJX_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page takes numbers separated by spaces; taken here as one number of 5 to 40 letters, digits and hyphens with a
// digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a T; seconds optional; an offset when the row states one.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
// The status of a number the firm does not hold: the page's 查询不到 (cannot be found) tab.
const UNKNOWN = 20;
// The stages of the page's tabs, which settle the parcel's stage, and of its in-transit tab, which only the rows refine.
const SETTLED: ReadonlyMap<number, Stage> = new Map([[50, 'exception'], [60, 'ready_for_pickup'], [61, 'delivered'], [62, 'failed_attempt']]);
const MOVING: ReadonlySet<number> = new Set([0, 10, 30]);
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** An LJX number, upper case and without spaces. */
export function normalizeLjxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's clock: an instant when the row states its offset, else its wall clock. The page shows it as written. */
function rowClock(value: string): Pick<CarrierEvent, 'time' | 'local_time'> & { wall: string } {
  const match = CLOCK.exec(value);
  const invalid = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  if (!match) throw invalid();
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) throw invalid();
  const wall = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
  if (!match[7]) return { wall, local_time: wall };
  const offset = match[7].toUpperCase() === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  const instant = explicitOffsetTime(`${wall}${offset}`);
  if (!instant) throw invalid();
  return { wall, time: instant.iso };
}

/** The tracker's reply for one number: the entry's rows newest first, each on the clock it states. */
export function parseLjxReply(body: string, raw: string): CarrierResult {
  const number = normalizeLjxNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('code' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.code !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(reply.data) || reply.data.length > 20) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const entries: unknown[] = reply.data;
  if (entries.some((entry) => !isRecord(entry) || typeof entry.waybillNo !== 'string')) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid entry`);
  // The tracker answers each number it is asked with an entry naming it.
  const entry = (entries as Record<string, unknown>[]).find((candidate) => squeeze(candidate.waybillNo as string) === number);
  if (!entry) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const status = entry.trackingStatus;
  if (typeof status !== 'number' || !Number.isSafeInteger(status)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  // A number without rows comes with an empty string in their place.
  const rows = entry.tracking === '' || entry.tracking === null || entry.tracking === undefined ? [] : entry.tracking;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  const origin = text(entry.startCountryName, 80);
  const destination = text(entry.countryName, 80);
  if (!rows.length) {
    if (status === UNKNOWN && !origin && !destination) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  }

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; wall: string; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.message, 500);
    const clock = text(row.occurTime, 40);
    // A row without a clock cannot be placed among the others.
    if (!description || !clock) continue;
    const { wall, ...when } = rowClock(clock);
    const key = JSON.stringify([wall, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ wall, index: kept.length, event: { ...when, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first by the clocks the rows state; rows of one minute keep the order the reply lists them in.
  kept.sort((a, b) => b.wall.localeCompare(a.wall) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  // A tab past transit settles the stage; the in-transit tab stands when no row has one.
  const settled = SETTLED.get(status);
  const stage = settled ?? (lead?.stage as Stage | undefined) ?? (MOVING.has(status) ? 'in_transit' : undefined);
  const country = countryCode(destination);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: settled || !lead ? 'carrier_map' : lead.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : destination ? { destination_country_name: destination } : {}),
    events,
  };
}
