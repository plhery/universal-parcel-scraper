/**
 * 3PE Express's tracker. The tracking page at 3peex.com posts up to ten numbers as `orderNos` to
 * `erp.3peex.com/api/api-server/track/searchByOrgBillNo`, which answers a row per number: the number
 * (`orderNo`), whether it found it (`success`), the last-mile carrier and its number (`carrier`,
 * `carrierNo`) and the scans (`trackDetailList`, else `trackAllDetailList`). A number it does not
 * hold gets a row with `success` false and its own message.
 *
 * A scan is read as the page reads it: its time (`trackTime`), its place (`locationEn`, else
 * `location`) and its text (`descriptionEn`, else `description`), with the ERP's code (`localCode`).
 * 3PE's ERP keeps a scan's time with its zone as an hour offset (`timezone`); a time with one is an
 * instant, else a wall clock. The order's `detail` names the destination country (`guoJia`).
 */
import { brandCarrierIds, carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan, movesNothing } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { hualeiLeftAt } from '../gzyl/usps-rows.js';
import { itdidaCountry } from '../whwdt/itdida.js';
import { statusMap, threePeEnglish, threePeRemark, threePeStage } from './status.js';

export const PROVIDER = '3PE Express';
export const THREE_PE_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const HOUR = 3_600_000;
// A 3PE number, 3PE and digits, or another reference the tracker takes: 6 to 40 letters and digits with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2025-11-21 14:45:10" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The tracker's message for a number it does not hold: 未找到此单号信息, "no record of this number".
const NOT_FOUND = /未找到|查无|不存在|not\s+found|no\s+record/i;
// The page's own reading of a delivery.
const DELIVERED = /deliver|签收|妥投|成功送达|已送达/i;
const NOT_DELIVERED = /out\s+for\s+delivery|attempt|fail|undeliver|派送中|未妥投|失败/i;

// A round that failed, which the ERP stamps with its own +8 beside the last mile's rows in their towns' offsets: at +8 it
// would come before the round, so its clock is the town's and its offset is not read.
const ROUND_FAILED = /^delivery failed$/i;
// Who a row names when it does not name the last mile: the 1ST group's own lines and the agents they ship through.
const AGENTS: ReadonlySet<string> = new Set(['first-line', 'land-logistics', 'wanguo-youlian']);

// A place whose end the ERP writes twice: "BUD BUD", "Example City, NJ 00000 NJ 00000".
const REPEATED_END = /^(.*?)(\S(?:.*\S)?)\s+\2$/;
// What the ERP writes for a scan made in its system, with no zone either: no place.
const NO_PLACE = /^online$/i;
// An origin airport's city by its pinyin initials: "NJ international airport" is Nanjing's.
const CHINESE_AIRPORT = /^(NJ|EZ|GZ)(?= international airport$)/i;
const CHINESE_CITIES: Readonly<Record<string, string>> = { NJ: 'Nanjing', EZ: 'Ezhou', GZ: 'Guangzhou' };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const first = (max: number, ...values: unknown[]) => values.map((value) => text(value, max)).find(Boolean) ?? '';

/** A 3PE number, upper case and without spaces, as the tracking page sends it. */
export function normalizeThreePeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A scan's time: an instant when it states its offset or carries the ERP's hour offset, given in milliseconds, else a wall clock. */
function readClock(value: unknown, zone: unknown): { when: Pick<CarrierEvent, 'time' | 'local_time'>; offset: number | null } | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { when: { time: new Date(value).toISOString() }, offset: null };
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const stated = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    const instant = new Date(`${wall}${stated}`);
    return { when: { time: instant.toISOString() }, offset: Date.parse(`${wall}Z`) - instant.getTime() };
  }
  const hours = typeof zone === 'number' ? zone : typeof zone === 'string' && /^[+-]?\d{1,2}(?:\.5)?$/.test(zone.trim()) ? Number(zone) : NaN;
  if (Number.isFinite(hours) && Math.abs(hours) <= 14) {
    return { when: { time: new Date(Date.parse(`${wall}Z`) - hours * HOUR).toISOString() }, offset: hours * HOUR };
  }
  return { when: { local_time: wall }, offset: null };
}

/**
 * The scans newest first. A wall clock is compared on the offset of the nearest scan that states one, the older ones first,
 * else on China's; the reply's own order, newest first, breaks ties.
 */
function newestFirst(scans: ReadonlyArray<{ event: CarrierEvent; offset: number | null }>): CarrierEvent[] {
  const near = (index: number): number => [...scans.slice(index), ...scans.slice(0, index).reverse()]
    .find(({ offset }) => offset !== null)?.offset ?? 8 * HOUR;
  return scans.map(({ event }, index) => ({ event, at: event.time ? Date.parse(event.time) : Date.parse(`${event.local_time!}Z`) - near(index) }))
    .sort((a, b) => b.at - a.at).map(({ event }) => event);
}

/**
 * The last-mile carrier's number, when 3PE names a carrier the catalog tracks and the number is one of its own. A
 * brand with several networks ("GOFO") is the network the number belongs to. A row that names 3PE's group or an
 * agent, not the last mile, is the carrier whose format the number alone matches.
 */
function handoff(row: Record<string, unknown>, own: string): { delivery_carrier: string; delivery_tracking_number: string } | null {
  const name = text(row.carrier, 64);
  const number = normalizeTrackingNumber(text(row.carrierNo, 64));
  if (!name || !number || number === own || !/^[A-Z0-9]{6,40}$/.test(number)) return null;
  const named = carrierIdFromName(name);
  const { carrier, confidence, candidates } = detectCarrierMatch(number);
  const brand = brandCarrierIds(name);
  const partner = named && !AGENTS.has(named) ? (candidates as string[]).find((id) => id === named)
    : brand.length ? brand.find((id) => id === carrier) : confidence === 'high' ? carrier : undefined;
  return partner && partner !== '3pe-express' ? { delivery_carrier: partner, delivery_tracking_number: number } : null;
}

/** The row for one number: the scans newest first, staged by their wording, and the last-mile carrier. */
export function parseThreePeReply(body: string, raw: string): CarrierResult {
  const number = normalizeThreePeNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.statusCode !== 200 || !Array.isArray(reply.data)) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const row = reply.data.find((candidate): candidate is Record<string, unknown> => isRecord(candidate)
    && [candidate.orderNo, candidate.orgBillNo, candidate.no, candidate.billNo].some((value) => typeof value === 'string' && value.trim().toUpperCase() === number));
  if (!row) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  if (row.success === false || row.errorMsg) {
    if (NOT_FOUND.test(first(200, row.message, row.errorMsg))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  }
  const scans = Array.isArray(row.trackDetailList) ? row.trackDetailList : row.trackAllDetailList ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const read: { event: CarrierEvent; offset: number | null }[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    if (scan.isHide === true || scan.isHide === 1) continue;
    const description = first(300, scan.descriptionEn, scan.englishDescription, scan.description, scan.desc, scan.trackContent, scan.content, scan.status, scan.remark);
    if (!description) continue;
    const clock = readClock(scan.trackTime ?? scan.tracktime ?? scan.time ?? scan.scanTime ?? scan.date, ROUND_FAILED.test(description) ? null : scan.timezone);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = first(160, scan.locationEn, scan.englishLocation, scan.location, scan.localtion, scan.address, scan.site, scan.city).replace(REPEATED_END, '$1$2').replace(NO_PLACE, '')
      .replace(CHINESE_AIRPORT, (code) => CHINESE_CITIES[code.toUpperCase()]!);
    const key = JSON.stringify([clock.when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const code = text(scan.localCode, 16);
    const staged = threePeStage(code, description)
      ?? (DELIVERED.test(description) && !NOT_DELIVERED.test(description) ? { stage: 'delivered' as Stage, source: 'carrier_map' } : null);
    const english = threePeEnglish(description);
    const remark = clock.when.local_time && threePeRemark(description, location);
    const when = remark ? { time: new Date(`${clock.when.local_time}+08:00`).toISOString() } : clock.when;
    read.push({ offset: remark ? 8 * HOUR : clock.offset, event: { ...when, description: english ?? description,
      ...(english ? { original_description: description } : {}), ...(location ? { location } : {}),
      ...(code ? { provider_code: code } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const events = newestFirst(read);
  // A notice after a scan, such as the duty's record after the delivery, does not take the headline.
  const latest = events.find((event) => !movesNothing(event, statusMap)) ?? events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // Where the last-mile carrier left the parcel, as a scan copied from USPS or GOFO says it.
  const leftAt = stage === 'delivered' ? hualeiLeftAt(lead!.description) : '';
  const country = isRecord(row.detail) ? itdidaCountry(text(row.detail.guoJia, 60)) : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(stage === 'delivered' && lead!.time ? { delivered_at: lead!.time } : {}),
    ...(leftAt ? { delivery_note: leftAt } : {}),
    ...(country ? { destination_country: country } : {}),
    events,
    ...handoff(row, number),
  };
}
