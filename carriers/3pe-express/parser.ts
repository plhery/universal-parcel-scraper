/**
 * 3PE Express's tracker. The tracking page at 3peex.com posts up to ten numbers as `orderNos` to
 * `erp.3peex.com/api/api-server/track/searchByOrgBillNo`, which answers a row per number: the number
 * (`orderNo`), whether it found it (`success`), the last-mile carrier and its number (`carrier`,
 * `carrierNo`) and the scans (`trackDetailList`, else `trackAllDetailList`). A number it does not
 * hold gets a row with `success` false and its own message.
 *
 * A scan is read as the page reads it: its time (`trackTime`), its place (`locationEn`, else
 * `location`) and its text (`descriptionEn`, else `description`). 3PE's ERP keeps a scan's time
 * with its zone as an hour offset (`timezone`); a time with one is an instant, else a wall clock.
 */
import { brandCarrierIds, carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = '3PE Express';
export const THREE_PE_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// A 3PE number, 3PE and digits, or another reference the tracker takes: 6 to 40 letters and digits with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2025-11-21 14:45:10" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The tracker's message for a number it does not hold: 未找到此单号信息, "no record of this number".
const NOT_FOUND = /未找到|查无|不存在|not\s+found|no\s+record/i;
// The page's own reading of a delivery.
const DELIVERED = /deliver|签收|妥投|成功送达|已送达/i;
const NOT_DELIVERED = /out\s+for\s+delivery|attempt|fail|undeliver|派送中|未妥投|失败/i;

/** 3PE's scans are free text, in Chinese or English: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const first = (max: number, ...values: unknown[]) => values.map((value) => text(value, max)).find(Boolean) ?? '';

/** A 3PE number, upper case and without spaces, as the tracking page sends it. */
export function normalizeThreePeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A scan's time: an instant when it states its offset or carries the ERP's hour offset, else a wall clock. */
function readClock(value: unknown, zone: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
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
  const hours = typeof zone === 'number' ? zone : typeof zone === 'string' && /^[+-]?\d{1,2}(?:\.5)?$/.test(zone.trim()) ? Number(zone) : NaN;
  if (Number.isFinite(hours) && Math.abs(hours) <= 14) {
    return { time: new Date(Date.parse(`${wall}Z`) - hours * 3_600_000).toISOString() };
  }
  return { local_time: wall };
}

/**
 * The last-mile carrier's number, when 3PE names a carrier the catalog tracks and the number is one of its own. A
 * brand with several networks ("GOFO") is the network the number belongs to.
 */
function handoff(row: Record<string, unknown>, own: string): { delivery_carrier: string; delivery_tracking_number: string } | null {
  const name = text(row.carrier, 64);
  const number = normalizeTrackingNumber(text(row.carrierNo, 64));
  if (!name || !number || number === own || !/^[A-Z0-9]{6,40}$/.test(number)) return null;
  const named = carrierIdFromName(name);
  const { carrier, candidates } = detectCarrierMatch(number);
  const partner = named ? (candidates as string[]).find((id) => id === named) : brandCarrierIds(name).find((id) => id === carrier);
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
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    if (scan.isHide === true || scan.isHide === 1) continue;
    const description = first(300, scan.descriptionEn, scan.englishDescription, scan.description, scan.desc, scan.trackContent, scan.content, scan.status, scan.remark);
    if (!description) continue;
    const when = readClock(scan.trackTime ?? scan.tracktime ?? scan.time ?? scan.scanTime ?? scan.date, scan.timezone);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = first(160, scan.locationEn, scan.englishLocation, scan.location, scan.localtion, scan.address, scan.site, scan.city);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    const staged = worded.source !== 'none' ? worded
      : DELIVERED.test(description) && !NOT_DELIVERED.test(description) ? { stage: 'delivered' as Stage, source: 'carrier_map' } : null;
    events.push({ ...when, description, ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, by instant or wall clock as each scan gives it; the reply's own order, newest first, breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
    ...handoff(row, number),
  };
}
