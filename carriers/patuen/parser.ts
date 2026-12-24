/**
 * Patuen's tracker. The tracking page at patuen.com posts the numbers, one per line, as `strNumber` to
 * `api.patuen.com/packetTrack/getPTTrack`, which answers `code` 0 and a row per number: the number
 * (`trackNo`), the scans (`trackDetails`: `eventTime`, `eventDetail`, `address`) and the parcel's summary
 * (`logisticsInfo`: `transitStatus`, the days in transit and the destination country in Chinese, `shipToCN`). A number
 * it holds nothing for gets a row with no scans and no summary, which the page words 暂无消息, "no news".
 *
 * The page reads a scan's time as it comes and shows it unchanged, so a time without an offset is a
 * wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { chineseCountryCode } from '../linhan/countries.js';

export const PROVIDER = 'Patuen';
export const PATUEN_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// Patuen publishes no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * The parcel's `transitStatus`, which the page lists as 运输中 in transit, 已签收 delivered, 已过期 expired,
 * 已到达 arrived, 投递失败 failed delivery, 异常 exception and 延迟 late. Only those that name a stage outright
 * set the parcel's; the others leave it to the scans.
 */
const PARCEL_STAGES: ReadonlyMap<string, Stage> = new Map([
  ['DELIVERED', 'delivered'],
  ['DELIVERY_FAILED', 'failed_attempt'],
  ['ABNORMAL', 'exception'],
]);

/** Patuen's scans are free text, in Chinese or English, without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Patuen number, upper case and without spaces, as the tracking page sends it. */
export function normalizePatuenNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A scan's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** The row for one number: the scans newest first, staged by their wording, and the parcel's status. */
export function parsePatuenReply(body: string, raw: string): CarrierResult {
  const number = normalizePatuenNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.code !== 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  const row = reply.data.find((candidate): candidate is Record<string, unknown> => isRecord(candidate)
    && typeof candidate.trackNo === 'string' && candidate.trackNo.trim().toUpperCase() === number);
  if (!row) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  const scans = row.trackDetails ?? [];
  const summary = row.logisticsInfo ?? null;
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  if (summary !== null && !isRecord(summary)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel summary`);
  if (!scans.length && !summary) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.eventDetail, 300);
    if (!description) continue;
    const when = readClock(scan.eventTime);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = text(scan.address, 160);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page sorts them; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const parcel = summary ? PARCEL_STAGES.get(text(summary.transitStatus, 40).toUpperCase()) : undefined;
  const country = summary ? text(summary.shipToCN, 60) : '';
  const iso = chineseCountryCode(country);
  const lead = leadingScan(events, statusMap);
  const stage = parcel ?? (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: parcel ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(iso ? { destination_country: iso } : country ? { destination_country_name: country } : {}),
    events,
  };
}
