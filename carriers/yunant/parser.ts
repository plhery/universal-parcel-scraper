/**
 * Yunant's tracker. The tracking page at yunant56.com posts up to ten numbers as `nos` to
 * `/api/track`, which answers `{ ok, items, skipped }`: an item per number (`no`) with `found`,
 * `error` and, for a number it holds, its waybill and last-mile numbers (`waybillNo`, `transNo`),
 * the line (`channel`), the latest status (`status`), the destination (`destination`) and the scans
 * (`scans`, newest first: `status`, `time`, `location`). `skipped` lists numbers whose format it
 * refuses; `ok` false carries the page's message, and `UPSTREAM_DOWN` when the tracker behind it is down.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { chineseCountryCode } from '../linhan/countries.js';

export const PROVIDER = 'Yunant Logistics';
export const YUNANT_MAX_BYTES = 512 * 1024;
const MAX_ITEMS = 10;
const MAX_EVENTS = 300;
// A waybill or a last-mile number, as the page takes it: 6 to 40 letters and digits with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2026-11-21 14:45:10" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})[-/](\d{2})[-/](\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The page's own reading of a delivery, before the shared rules.
const DELIVERED = /签收|已送达|投递成功|已投递|妥投|delivered/i;
const NOT_DELIVERED = /out\s+for\s+delivery|attempt|fail|undeliver|派送中|未妥投|失败/i;

/** Yunant's scans are free text, in Chinese or English: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** A Yunant number, upper case and without spaces, as the tracking page sends it. */
export function normalizeYunantNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A scan's time: an instant when it states its offset, else the wall clock it gives. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (year < 2000 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

/**
 * The last-mile carrier and its number, when the line names a carrier the catalog tracks and the
 * number is one of its own. A line's name is Chinese with the carrier's Latin name in it (美国USPS专线),
 * so each Latin word is tried as well as the whole name.
 */
function handoff(item: Record<string, unknown>, own: string): { delivery_carrier: string; delivery_tracking_number: string } | null {
  const number = normalizeTrackingNumber(text(item.transNo, 64));
  if (!number || number === own || !/^[A-Z0-9]{6,40}$/.test(number)) return null;
  const channel = text(item.channel, 80);
  const names = [channel, ...(channel.match(/[A-Za-z][A-Za-z0-9&.-]*/g) ?? [])];
  const candidates = detectCarrierMatch(number).candidates as string[];
  const partners = new Set(names.map((name) => carrierIdFromName(name)).filter((id): id is string => !!id && id !== 'yunant' && candidates.includes(id)));
  return partners.size === 1 ? { delivery_carrier: [...partners][0]!, delivery_tracking_number: number } : null;
}

/** The item for one number: the scans newest first, staged by their wording, and the last-mile carrier. */
export function parseYunantReply(body: string, raw: string): CarrierResult {
  const number = normalizeYunantNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.ok !== true) {
    if (reply.code === 'UPSTREAM_DOWN') throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  }
  const items = reply.items ?? [];
  const skipped = reply.skipped ?? [];
  if (!Array.isArray(items) || items.length > MAX_ITEMS || !Array.isArray(skipped)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The tracker refuses the number's format.
  if (skipped.some((entry) => normalizeTrackingNumber(text(entry, 64)) === number)) {
    throw new InvalidInputError(PROVIDER, `${PROVIDER} does not take this number's format`);
  }
  const own = items.filter((item): item is Record<string, unknown> => isRecord(item) && normalizeTrackingNumber(text(item.no, 64)) === number);
  if (own.length !== 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  const item = own[0]!;
  if (item.found !== true) {
    // An item the tracker could not read now is not a missing one.
    if (item.error === true || item.found !== false) throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
    throw new NotFoundError(PROVIDER);
  }
  const scans = item.scans ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const rows: { event: CarrierEvent; index: number }[] = [];
  scans.forEach((scan, index) => {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.status, 300);
    if (!description) return;
    const when = readClock(scan.time);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = text(scan.location, 160);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    const staged = worded.source !== 'none' ? worded
      : DELIVERED.test(description) && !NOT_DELIVERED.test(description) ? { stage: 'delivered' as Stage, source: 'carrier_map' } : null;
    rows.push({ event: { ...when, description, ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) }, index });
  });
  // The tracker holds the number without a scan to show.
  if (!rows.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, by instant or wall clock as each scan gives it; the reply's own order, newest first, breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  rows.sort((a, b) => (sortKey(a.event) < sortKey(b.event) ? 1 : sortKey(a.event) > sortKey(b.event) ? -1 : a.index - b.index));
  const ordered = rows.map(({ event }) => event);
  const latest = ordered[0]!;
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const destination = chineseCountryCode(text(item.destination, 80));
  const line = text(item.channel, 80);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(line.length > 1 ? { service_name: line } : {}),
    events: ordered,
    ...handoff(item, number),
  };
}
