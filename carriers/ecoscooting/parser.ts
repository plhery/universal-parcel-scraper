import { IndeterminateError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { epochMillisTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isSheinPackageNumber } from '../../core/detection/shein.js';
import { ecoscootingRequestNumber, isEcoscootingLabel } from './number.js';
import { ecoscootingStatus, isEcoscootingReturn } from './status.js';

const DELIVERED = 'Your shipment has been delivered successfully';
const COLLECTED = ['PUDO Sign Success', ['Your shipment has been collected by consignee at the parcelshop']] as const;
/** Status name and descriptions that confirm each completion code. */
const COMPLETION_LABELS = new Map<string, readonly [string, readonly string[]]>([
  // GTMS scans come in their own wording, in the last-mile one or in a delivery partner's bare word.
  ['GTMS_SIGNED', ['Delivery Success', ['Parcel has been delivered successfully', DELIVERED, 'delivered']]],
  ['LM_SIGN_SUCCESS', ['Delivery Success', [DELIVERED]]],
  ['GTMS_PUDO_SIGNED', COLLECTED],
  ['PUDO_SIGN_SUCCESS', COLLECTED],
]);
/** Scans that place the parcel at a pickup point, in either code family. */
const PICKUP_POINT_CODES = new Set(['GTMS_PUDO_INBOUND', 'GTMS_STA_SIGNED', 'GTMS_PUDO_SIGNED',
  'PUDO_INBOUND', 'PUDO_DELIVERY', 'PUDO_SIGN_SUCCESS']);

/** The shop's check-in, and the courier's leaving the parcel there, which can be filed after it. */
const CHECKED_IN = new Set(['GTMS_PUDO_INBOUND', 'PUDO_INBOUND']);
const LEFT_THERE = new Set(['GTMS_STA_SIGNED', 'PUDO_DELIVERY']);

/** The shop's own scans, its check-in and the recipient's collection, by the codes seen on Spain's clock in Portugal. */
const SHOP_SCANS = new Set(['PUDO_INBOUND', 'PUDO_SIGN_SUCCESS']);
const HOUR_MS = 3_600_000;

/** The country alone, which some scans give for their town: every parcel is Spanish or Portuguese. */
const COUNTRY_ONLY = /^(?:ES|PT|Spain|Portugal)$/i;

/**
 * The gateway's answers for a number it holds no order under: the older order query error, and
 * `B00604` that replaced it, which a made-up number, an expired label and a stray word all get.
 */
const UNKNOWN_ORDER: ReadonlySet<string> = new Set(['query logisticOrder by mailNo error', 'Logistics tracking number out of scope']);

export function normalizeEcoscootingNumber(raw: string): string {
  return ecoscootingRequestNumber(raw);
}

export function parseEcoscooting(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeEcoscootingNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError('Ecoscooting');
  // The same query error is returned for absent and unavailable orders. It
  // neither identifies a parcel nor proves that Ecoscooting does not know it.
  if (payload.success !== 'true') throw new IndeterminateError('Ecoscooting', 'Ecoscooting could not complete the tracking query',
    typeof payload.errorMsg === 'string' && UNKNOWN_ORDER.has(payload.errorMsg) ? { reason: 'portal_not_found' } : {});
  if (!isRecord(payload.packageParam)) throw new SchemaError('Ecoscooting', 'Ecoscooting returned a different parcel');
  // A SHEIN package number is the shop's order: the listing names it beside
  // Ecoscooting's own label, 18 digits in Spain or a `CN` reference in
  // Portugal, which the parcel then goes by.
  const listed = payload.packageParam;
  const label = isSheinPackageNumber(number) && listed.outOrderId === number && typeof listed.trackingNumber === 'string'
    && isEcoscootingLabel(listed.trackingNumber) ? listed.trackingNumber : number;
  if (listed.trackingNumber !== label) throw new SchemaError('Ecoscooting', 'Ecoscooting returned a different parcel');
  if (!Array.isArray(payload.statuses) || payload.statuses.length > 500 || !payload.statuses.every(isRecord)) throw new SchemaError('Ecoscooting');
  // A parcel announced to Ecoscooting but not yet handed over is listed without scans.
  if (!payload.statuses.length) throw new NoHistoryError('Ecoscooting', 'Ecoscooting lists the parcel without scans', { reason: 'listed' });
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  const shopScans = new Set<CarrierEvent>();
  for (const row of payload.statuses) {
    const code = clean(row.actionCode, 64);
    const description = clean(row.description, 500) || clean(row.statusName, 500);
    if (!code || !description) throw new SchemaError('Ecoscooting', 'Ecoscooting returned an incomplete scan');
    if (['trackingNumber', 'mailNo'].some(key => row[key] != null && row[key] !== number && row[key] !== label)) throw new SchemaError('Ecoscooting', 'Ecoscooting returned a scan for a different parcel');
    if (row.opTimestamp != null && (typeof row.opTimestamp !== 'string' || !/^\d{13}$/.test(row.opTimestamp))) throw new SchemaError('Ecoscooting', 'Ecoscooting returned an invalid millisecond timestamp');
    const time = row.opTimestamp == null ? null : epochMillisTime(row.opTimestamp);
    if (row.opTimestamp != null && !time) throw new SchemaError('Ecoscooting', 'Ecoscooting returned an invalid scan timestamp');
    const display = clean(row.datetime, 64);
    const mapped = ecoscootingStatus(code, description);
    const place = clean(row.location, 120);
    // Either code family may come with or without completion flags. A delivery
    // or a collection needs its exact code and both affirmative labels, and
    // flags, when present, must both affirm it.
    const labels = COMPLETION_LABELS.get(code);
    const flagsAgree = (!Object.hasOwn(row, 'statusGroup') && !Object.hasOwn(row, 'status'))
      || (row.statusGroup === 'delivered' && row.status === 'finish');
    const completed = !!labels && row.statusName === labels[0] && labels[1].includes(description) && flagsAgree;
    if (mapped?.stage === 'delivered' && !completed) throw new IndeterminateError('Ecoscooting', 'Ecoscooting returned inconsistent delivery evidence');
    const event: CarrierEvent = { ...(time ? { time: time.iso } : display ? { provider_time_text: display } : {}), description,
      ...(place && !COUNTRY_ONLY.test(place) ? { location: place } : {}), provider_code: code, ...(mapped ? { stage: mapped.stage } : {}),
      ...(isEcoscootingReturn(code) ? { provider_leg: 'return' } : {}) };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key); events.push(event);
    if (time && SHOP_SCANS.has(code) && row.timezone === '0') shopScans.add(event);
  }
  if (label.startsWith('CNPRT') || postcodeCountry(cleanScalar(listed.toZipcode, 32) ?? '') === 'PT') onPortugueseClock(events, shopScans);
  // The last-mile station lists its exception or failed attempt first and the
  // return it decides at the same second: the parcel goes back, so the return leads.
  const returning = events.findIndex(event => event.provider_leg === 'return');
  if (returning > 0 && events[0]!.time && events.slice(0, returning + 1).every(event => event.time === events[0]!.time
    && (event.stage === 'exception' || event.stage === 'failed_attempt' || event.stage === 'returned'))) {
    events.unshift(...events.splice(returning, 1));
  }
  // The courier's leaving the parcel filed after the shop checked it in tells nothing new: it still waits there.
  events.forEach((event, index) => {
    if (LEFT_THERE.has(event.provider_code!) && CHECKED_IN.has(String(events.slice(index + 1).find(({ stage }) => stage)?.provider_code))) {
      Object.assign(event, { stage: 'ready_for_pickup', stage_source: 'none' });
    }
  });
  const latest = events[0]!;
  const moved = events.find(event => event.stage_source !== 'none') ?? latest;
  const current = ecoscootingStatus(String(moved.provider_code), moved.description);
  const dims = isRecord(payload.packageParam.dimWeight) ? payload.packageParam.dimWeight : {};
  const grams = typeof dims.weight === 'string' && /^\d+(?:\.\d+)?$/.test(dims.weight) ? Number(dims.weight) : Number.NaN;
  // The destination's postcode and town, the whole of the recipient's address the reply gives.
  const destination = [cleanScalar(listed.toZipcode, 32), clean(listed.toCity, 120)].filter(Boolean).join(' ');
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, expected_delivery: null,
    ...(current?.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(dims.weightUnit === 'g' && Number.isFinite(grams) && grams > 0 ? { weight_kg: grams / 1000 } : {}),
    ...(destination ? { receiver_address: destination } : {}),
    ...pickupPoint(payload.popStationParam, events),
    ...(current?.stage === 'ready_for_pickup' ? openingHours(payload.popStationParam, events, listed.toZipcode) : {}), events: events.slice(0, 100) };
}

/** The country of the destination's postcode: five digits in Spain, seven in Portugal. */
function postcodeCountry(code: string): 'ES' | 'PT' | null {
  return /^\d{5}$/.test(code) ? 'ES' : /^\d{4}-?\d{3}$/.test(code) ? 'PT' : null;
}

/**
 * A Portuguese shop can stamp its own scans on Spain's clock, an hour ahead, though the row calls them UTC like the
 * courier's beside them: checked in exactly an hour after the courier left the parcel, or read before it happened. Such
 * scans go back that hour. A shop on the right clock is told by a courier's scan within the hour before its check-in, and
 * the collection follows the check-in. In summer time neither has been seen, so those stay as stated.
 */
function onPortugueseClock(events: readonly CarrierEvent[], shopScans: ReadonlySet<CarrierEvent>): void {
  const at = (event: CarrierEvent): number => Date.parse(event.time ?? '');
  let ahead = false;
  for (const scan of events.filter(event => shopScans.has(event)).sort((one, other) => at(one) - at(other))) {
    const free = !events.some(event => !shopScans.has(event) && at(event) > at(scan) - HOUR_MS && at(event) <= at(scan));
    if (CHECKED_IN.has(scan.provider_code!)) ahead = free;
    if (ahead && free) scan.time = epochMillisTime(at(scan) - HOUR_MS)!.iso;
  }
}

// A shop's name and address and the PIN the parcel is collected with, from the
// scan that places the parcel there. They stay after collection so the parcel
// still says where it was collected, but not once it leaves uncollected: on a
// new round, at the door or on its way back to the sender. The shop's phone and
// the station id are never read.
function pickupPoint(station: unknown, events: CarrierEvent[]): { pickup_point?: string; pickup_code?: string } {
  const latest = events.find(event => event.stage);
  if (!isRecord(station) || !latest || !PICKUP_POINT_CODES.has(String(latest.provider_code))) return {};
  // The address joins its parts with commas and spells an empty one "NaN".
  const address = clean(station.detailAddress, 300).split(',').map(part => part.trim())
    .filter(part => part && !/^(?:NaN|null|undefined)$/i.test(part)).join(', ');
  const lines = [...new Set([clean(station.stationName, 160), address].filter(Boolean))];
  const pin = cleanScalar(station.pinCode, 40);
  return { ...(lines.length ? { pickup_point: lines.join('\n') } : {}), ...(pin ? { pickup_code: pin } : {}) };
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/**
 * The shop's week, as "Monday(09:15-14:00, 17:00-20:15)…Sunday(Cerrado)", on the clock of the delivery's own postcode.
 * A weekday it leaves out is not told, and a week in other words tells nothing.
 */
function openingHours(station: unknown, events: readonly CarrierEvent[], postcode: unknown): { pickup_hours?: PickupHours } {
  const written = isRecord(station) && PICKUP_POINT_CODES.has(String(events.find(event => event.stage)?.provider_code)) ? clean(station.officeTime, 1_000) : '';
  const code = cleanScalar(postcode, 32) ?? '';
  const country = postcodeCountry(code);
  if (!country || !/^(?:[A-Z][a-z]+\([^()]*\)\s*)+$/.test(written)) return {};
  const week: (DayHours | null)[] = WEEKDAYS.map(() => null);
  for (const [, name, times] of written.matchAll(/([A-Z][a-z]+)\(([^()]*)\)/g)) {
    const day = WEEKDAYS.indexOf(name!);
    if (day < 0) return {};
    const spans = times!.split(',').map(span => /^\s*(\d{2}:\d{2})-(\d{2}:\d{2})\s*$/.exec(span));
    week[day] = /^\s*(?:Cerrado|Fechado|Encerrado|Closed)\s*$/i.test(times!) ? [] : spans.every(span => span !== null) ? dayHours(spans.map(([, from, until]) => [from, until])) : null;
  }
  const hours = pickupHours({ time_zone: pointTimeZone(country, code), read_at: new Date().toISOString(), week });
  return hours ? { pickup_hours: hours } : {};
}
