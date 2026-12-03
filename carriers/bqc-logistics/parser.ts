/**
 * BQC Logistics's tracker. The tracking page at 1001000.com posts the numbers as `queryCode` to
 * `www.1001000.com/newwl/customerService/queryTracks`, which answers `code` 0 and a row per parcel it holds: the
 * customer's order number (`strCwcustomerewbcode`), BQC's number (`strHawbcode`), the express network's number
 * (`strCwserverewbcode`), the destination (`strDtcode`), the latest text and the scans (`listWBTColumns`:
 * `wbtwbtoccurdate`, `wbtwbtlocation`, `wbtwbtdescription`). A number it does not hold gets no row, so an unknown
 * one alone gets an empty list.
 *
 * The page shows a scan's time as it comes: a time that states its offset keeps it, and one without is a wall clock.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'BQC Logistics';
export const BQC_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The site gives no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// An onward number, as the result keeps one.
const ONWARD = /^[A-Z0-9]{4,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The numbers a row answers to: BQC's, the express network's and the customer's order number.
const KEYS = ['strHawbcode', 'strCwserverewbcode', 'strCwcustomerewbcode'] as const;

/** BQC's scans are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** A BQC number, upper case and without spaces, as the tracking page sends it. */
export function normalizeBqcNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/**
 * A time: an instant that keeps the offset it states, else a wall clock, checked as a real date and time. `order`
 * sorts both, a wall clock as if it were UTC: scans from both sides of a line rarely share a minute.
 */
function readClock(value: unknown): { when: Pick<CarrierEvent, 'time' | 'local_time'>; order: number } | null {
  const raw = text(value, 40);
  const match = CLOCK.exec(raw);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  if (match[7]) {
    const instant = explicitOffsetTime(raw.replace(' ', 'T'));
    return instant ? { when: { time: instant.iso }, order: instant.timestamp } : null;
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  return { when: { local_time: wall }, order: Date.parse(`${wall}Z`) };
}

/** The row for one number: its scans newest first, staged by their wording, with the express network's number. */
export function parseBqcReply(body: string, raw: string): CarrierResult {
  const number = normalizeBqcNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.code !== 0 && reply.code !== '0') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (reply.data === null || reply.data === undefined) throw new NotFoundError(PROVIDER);
  if (!Array.isArray(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  if (!reply.data.length) throw new NotFoundError(PROVIDER);
  // Only a row that names the whole number is its answer; any other row is another parcel and is not read.
  const row = reply.data.find((candidate): candidate is Record<string, unknown> => isRecord(candidate)
    && KEYS.some((key) => normalizeTrackingNumber(text(candidate[key], 64)) === number));
  if (!row) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  const scans = row.listWBTColumns ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.wbtwbtdescription, 300);
    if (!description) continue;
    const clock = readClock(scan.wbtwbtoccurdate);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = text(scan.wbtwbtlocation, 160);
    const key = JSON.stringify([clock.when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    const event: CarrierEvent = { ...clock.when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => order.get(b)! - order.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const onward = normalizeTrackingNumber(text(row.strCwserverewbcode, 64));
  const country = text(row.strDtcode, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(ONWARD.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
