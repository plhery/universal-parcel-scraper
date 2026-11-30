import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, countryTimeZone, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { lionQueenEnglish, lionQueenLeg, lionQueenStage, statusMap } from './status.js';

export const PROVIDER = 'Lion Queen';
export const CARRIER = 'lion-queen';
// One order's reply is a few kilobytes.
export const LION_QUEEN_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 500;
// The tracker takes the last-mile number, the transfer number or the customer's order number.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
// The answer for a number it holds no order under: code 500, "order information not found", no data.
const NOT_FOUND = '未找到订单信息';
// A row the destination's carrier wrote, which the tracker copies after that country's code: "FR, Votre colis est livré …".
const RELAYED = /^([A-Z]{2}), (\S.*)$/;
// The numbers a record answers to: the one asked, the last mile's, the transfer and the customer's order.
const IDENTITIES = ['searchNumber', 'trackingNumber', 'transferNumber', 'orderNumber'] as const;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A Lion Queen number, without spaces or hyphens. */
export function normalizeLionQueenNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Lion Queen numbers are 6 to 40 letters and digits');
  return number;
}

function text(record: Json, key: string, max = 300): string {
  const value = record[key];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max * 4) throw new SchemaError(PROVIDER, 'Lion Queen returned an invalid tracking field');
  return clean(value, max);
}

function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  if (!match) throw new SchemaError(PROVIDER, 'Lion Queen returned an invalid row time');
  const [, year, month, day, hour, minute, second] = match.map(Number) as [number, number, number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute) {
    throw new SchemaError(PROVIDER, 'Lion Queen returned an invalid row time');
  }
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`;
}

/** Where a row's wall clock was read: the origin country, and the destination's zone, which keeps one clock. */
interface Clocks { readonly origin: string | null; readonly arrival: string | null }

/**
 * One row, on its wall clock, which states no zone. A row the destination's carrier wrote comes after
 * its country's code, which becomes the row's place, so that country's clock dates it. Lion Queen's
 * own steps up to the flight's take-off happen in the origin country, the record's `fromCountry`,
 * which becomes their place. The landing and the notice to the customs broker name no place, as the
 * flight may land in a neighbour of the destination, and come on the destination's clock: on China's,
 * the sample's flight would land four and a half hours after taking off for France. They are dated
 * on the destination's zone when the country keeps one. A step written in Chinese shows the English
 * the tracking page gives it.
 */
function row(item: unknown, clocks: Clocks): CarrierEvent | undefined {
  if (!isRecord(item)) throw new SchemaError(PROVIDER, 'Lion Queen returned an invalid row');
  const local = wallClock(text(item, 'trackingTime', 40));
  const written = text(item, 'trackingDescription');
  if (!written) return undefined;
  const relayed = RELAYED.exec(written);
  const country = relayed && countryCode(relayed[1]) === relayed[1] ? relayed[1] : undefined;
  const sentence = country ? relayed![2]! : written;
  const description = lionQueenEnglish(sentence) ?? sentence;
  const leg = country ? undefined : lionQueenLeg(description);
  const place = country ?? (leg === 'origin' && clocks.origin ? clocks.origin : undefined);
  const arrived = leg === 'arrival' && clocks.arrival ? isoTime(local, clocks.arrival)?.iso : undefined;
  const staged = lionQueenStage(description);
  return { local_time: local, ...(arrived ? { time: arrived, time_zone: clocks.arrival!, time_zone_basis: 'destination' as const } : {}),
    description, ...(place ? { location: place } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
}

/**
 * The reply of `POST /ws/track/api/for/company` for one number: `data` holds an order per number the
 * tracker knows, with its rows oldest first. Only an order that answers to the whole number asked is
 * read. The last mile's number (`trackingNumber`) becomes `delivery_tracking_number`, and the result
 * names La Poste when La Poste's own rule claims it whole as a Colissimo number. The customer's order
 * number (`orderNumber`), the transfer number and the tracker's status code are never read into the
 * result.
 */
export function parseLionQueen(payload: unknown, raw: string): CarrierResult {
  const number = normalizeLionQueenNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Lion Queen returned an invalid tracking response');
  if (payload.code === 500 && payload.message === NOT_FOUND && payload.data === null && payload.succeed === false) {
    throw new NotFoundError(PROVIDER, 'Lion Queen has no order under this number');
  }
  if (payload.code !== 200 || payload.succeed !== true) throw new IndeterminateError(PROVIDER, 'Lion Queen did not answer the lookup');
  if (!Array.isArray(payload.data) || payload.data.length > 10) throw new SchemaError(PROVIDER, 'Lion Queen returned an invalid tracking response');
  const orders = payload.data.filter(isRecord)
    .filter((order) => IDENTITIES.some((key) => normalizeTrackingNumber(text(order, key, 64)) === number));
  if (!orders.length) throw new IndeterminateError(PROVIDER, 'Lion Queen answered for another number');
  if (orders.length > 1) throw new SchemaError(PROVIDER, 'Lion Queen returned several orders for the number');
  const order = orders[0]!;

  const lastMile = normalizeTrackingNumber(text(order, 'trackingNumber', 64));
  const own = ['orderNumber', 'transferNumber'].map((key) => normalizeTrackingNumber(text(order, key, 64)));
  const onward = /^[A-Z0-9]{6,40}$/.test(lastMile) && !own.includes(lastMile) ? lastMile : '';
  const detected = onward ? detectCarrierMatch(onward) : undefined;
  const partner = detected?.confidence === 'high' && detected.carrier === 'la-poste' ? 'la-poste' : undefined;

  const items: unknown = order.items;
  if (items !== undefined && items !== null && !Array.isArray(items)) throw new SchemaError(PROVIDER, 'Lion Queen returned an invalid history');
  const rows = (items ?? []) as unknown[];
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Lion Queen returned an invalid history');
  const destination = countryCode(text(order, 'country', 60));
  const clocks: Clocks = { origin: countryCode(text(order, 'fromCountry', 60)), arrival: countryTimeZone(destination) };
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  // The rows come oldest first; the result lists them newest first, as the tracking page does.
  for (const item of [...rows].reverse()) {
    const event = row(item, clocks);
    if (!event) continue;
    const key = JSON.stringify([event.local_time, event.description, event.location]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed', deliveryCarrier: partner, deliveryTrackingNumber: onward || undefined });
  }

  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time! }),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(partner ? { delivery_carrier: partner } : {}),
    ...(onward ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
