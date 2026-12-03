/**
 * Banling International Logistics's tracker. The tracking page at banlingwuliu.com asks
 * `banlingwuliu.com/api/track/logistics/query?number=` and reads `datas`: the number, the onward channel and
 * its number (`oriChannel`, `oriNumber`), the origin and destination countries, the parcel's status and the
 * scans (`events`: `time`, `location`, `content`, `status`). The service answers `code` 1 when it looked the
 * number up; for a number it does not hold, `datas` is empty. The page's script carries a sample reply,
 * whose scan statuses are those mapped here.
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

export const PROVIDER = 'Banling International Logistics';
export const BANLING_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The site gives no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// An onward number, as the result keeps one.
const ONWARD = /^[A-Z0-9]{4,40}$/;
// An ISO time with its offset, as the sample gives it.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

// The scan statuses of the page's sample reply.
const STATUSES = new Map<string, Stage>([
  ['InfoReceived', 'registered'],
  ['PickedUp', 'accepted'],
  ['Departure', 'in_transit'],
  ['OutForDelivery', 'out_for_delivery'],
  ['Delivered', 'delivered'],
]);

/** What the map says about one scan: the stage of its status. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? STATUSES.get(code) : undefined), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** A Banling number, upper case and without spaces, as the tracking page sends it. */
export function normalizeBanlingNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** The parcel for one number: its scans newest first, staged by status or wording, and its onward number. */
export function parseBanlingReply(body: string, raw: string): CarrierResult {
  const number = normalizeBanlingNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page shows the service's message for any other code.
  if (reply.code !== 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const parcel = reply.datas;
  if (parcel === null || parcel === undefined || (isRecord(parcel) && !Object.keys(parcel).length)) throw new NotFoundError(PROVIDER);
  if (!isRecord(parcel) || typeof parcel.number !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  if (parcel.number.trim().toUpperCase() !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const scans = parcel.events ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<string, number>();
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.content, 300);
    if (!description) continue;
    const clock = text(scan.time, 40);
    const instant = INSTANT.test(clock) ? explicitOffsetTime(clock) : null;
    if (!instant) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const time = instant.iso;
    order.set(time, instant.timestamp);
    const location = text(scan.location, 160);
    const code = text(scan.status, 40);
    const key = JSON.stringify([time, description, location, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = code ? STATUSES.get(code) : undefined;
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    events.push({ time, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => order.get(b.time!)! - order.get(a.time!)!);
  const latest = events[0]!;
  const summary = STATUSES.get(text(parcel.status, 40));
  const lead = leadingScan(events, statusMap);
  const stage = summary === 'delivered' ? summary : lead?.stage as Stage | undefined;
  const onward = normalizeTrackingNumber(text(parcel.oriNumber, 64));
  const country = text(parcel.destCountry, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: summary === 'delivered' ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(ONWARD.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
