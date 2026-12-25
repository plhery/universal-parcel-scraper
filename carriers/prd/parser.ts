import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { isJAndTGermanyCopy, jAndTGermanyCopyClock, onJAndTGermanyCopyClock } from '../j-and-t-de/copies.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { prdStage } from './status.js';

export const PROVIDER = 'Prime Express';
export const PRD_MAX_BYTES = RTB56_MAX_BYTES;

// PRD and thirteen digits.
const NUMBER = /^PRD\d{13}$/;
const REFERENCE = /^[A-Z0-9]{6,40}$/;
// The networks the line was seen handing parcels to, which their own rules claim whole.
const PARTNERS: ReadonlySet<string> = new Set(['j-and-t-de']);
const MAX_EVENTS = 100;

/** A Prime Express parcel number; anything else is not one its tracker is asked about. */
export function normalizePrdNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Prime Express parcel numbers are PRD and thirteen digits');
  return number;
}

// The line's record of an order, twice at one moment: its data on UTC's clock, the order received on China's, eight
// hours ahead. Neither names a place, and DHL's record of the data, in Germany, can stand between them.
const ORDER_DATA = 'Shipment information received';
const ORDER_RECEIVED = 'Order Received';
const CHINA_AHEAD_MS = 8 * 60 * 60_000;

/** The scans, with the two records of the order at their instant when they are one moment on the two clocks. */
function onOrderClocks(events: CarrierEvent[]): CarrierEvent[] {
  const wall = (event: CarrierEvent) => Date.parse(`${event.local_time}Z`);
  const [data, received] = [ORDER_DATA, ORDER_RECEIVED].map((words) => events.find((event) => event.description === words && event.local_time && !event.location));
  if (!data || !received || Math.abs(wall(received) - wall(data) - CHINA_AHEAD_MS) > 60_000) return events;
  return events.map((event) => {
    const offset = event === data ? '+00:00' : event === received ? '+08:00' : '';
    const time = offset && explicitOffsetTime(`${event.local_time}${offset}`)?.iso;
    if (!time) return event;
    const dated: CarrierEvent = { time, ...event };
    delete dated.local_time;
    return dated;
  });
}

/**
 * The reply of the tracker's `Service.ashx` lookup for one number: `data`
 * holds an entry per number, with the scans newest first, each a wall clock
 * without an offset, a place and English wording. Only the entry whose
 * `server_hawbcode` is the whole number asked is read. The merchant's order
 * reference and the proof of delivery are never read.
 * `channel_hawbcode` is the delivering network's number.
 */
export function parsePrd(payload: unknown, raw: string): CarrierResult {
  const number = normalizePrdNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  // J&T Express Germany's rows, copied in German once the parcel is handed to it, keep their wall clock on the offset
  // those copies keep, an hour behind UTC, not on the clock of the German place they name. Among them the delivery can
  // be in English ("Shipment delivered"), on the same offset.
  const scans = rtb56Scans(rows, PROVIDER, prdStage, { offsets: false });
  const copied = scans.some((event) => isJAndTGermanyCopy(event.description ?? ''));
  const events = onOrderClocks(scans.map((event) => (copied && event.description === 'Shipment delivered' ? onJAndTGermanyCopyClock(event) : jAndTGermanyCopyClock(event))));
  const newest = events[0]!;
  const staged = events.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const channel = normalizeTrackingNumber(rtb56Text(item, 'channel_hawbcode', PROVIDER, 64));
  const handedTo = REFERENCE.test(channel) && channel !== number ? channel : '';
  const detected = handedTo ? detectCarrierMatch(handedTo) : undefined;
  const partner = detected?.confidence === 'high' && PARTNERS.has(detected.carrier) ? detected.carrier : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time ?? null,
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...rtb56SignedBy(item, events, stage),
    ...(partner ? { delivery_carrier: partner } : {}),
    ...(handedTo ? { delivery_tracking_number: handedTo } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
