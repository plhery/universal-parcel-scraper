import { DateTime } from 'luxon';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from '../../core/catalog/postcode.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InputRequiredError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectBy } from '../../core/result/pickup.js';
import { dayHours, pickupHours, pointTimeZone, type PickupHours } from '../../core/result/pickupHours.js';
import { windowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { glsNlCode, glsNlStage } from './status.js';

export const PROVIDER = 'GLS Netherlands';
export const GLS_NL_ZONE = 'Europe/Amsterdam';
// A long history with a ParcelShop's photo stays well under this.
export const GLS_NL_MAX_BYTES = 1024 * 1024;
/**
 * The 14-digit parcel number, the 11- or 12-digit GLS number a parcel from
 * abroad keeps (its 14-digit form starts with 00 and ends in another check
 * digit), or the 8-character track ID.
 */
const NUMBER = /^(?:\d{11,12}|\d{14}|(?=[A-Z0-9]{8}$)(?=.*[A-Z])[A-Z0-9]{8})$/;
const DUTCH_POSTCODE = /^([1-9]\d{3}) ?([A-Z]{2})$/;
// GLS's clocks, with milliseconds at times and never an offset.
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,7})?$/;
const MAX_SCANS = 300;
const MAX_EVENTS = 100;
const ENDED: ReadonlySet<Stage> = new Set(['delivered', 'returned']);

/** A GLS Netherlands number in capitals, as the tracker takes it; anything else is not one GLS issues. */
export function normalizeGlsNlNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) {
    throw new InvalidInputError(PROVIDER, 'GLS Netherlands numbers are 11, 12 or 14 digits, or an 8-character track ID');
  }
  return number;
}

/**
 * The recipient's postcode, which GLS asks for with every number: a Dutch
 * one without its space, any other as typed, in capitals. Without it the
 * tracker shows nothing, so no request is made.
 */
export function normalizeGlsNlPostcode(raw: string | null | undefined): string {
  const postcode = deliveryPostcodeText(raw ?? '');
  if (!postcode) throw new InputRequiredError(PROVIDER, 'postcode', 'GLS Netherlands shows a parcel only with its delivery postcode');
  const dutch = DUTCH_POSTCODE.exec(postcode);
  if (dutch) return `${dutch[1]}${dutch[2]}`;
  if (!DELIVERY_POSTCODE.test(postcode)) throw new InvalidInputError(PROVIDER, 'GLS Netherlands requires a valid delivery postcode');
  return postcode;
}

const text = (value: unknown, maxLength = 300) => clean(value, maxLength);
const integer = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 100_000 ? value : null);

/** The numbers the reply files the parcel under: its parcel number, its GLS number and its track ID. */
function identifiers(payload: JsonObject): string[] {
  return [payload.parcelNo, payload.gpNo, payload.uniqueNo]
    .map((value) => normalizeTrackingNumber(text(value, 32)))
    .filter(Boolean);
}

/** A depot's name without the code GLS adds after some, as "RUP Essen DE 043" or "Kaunas LT1KAU". */
function depotName(value: unknown, country: string): string {
  const name = text(value, 120);
  if (!name || name === '-') return '';
  const code = country ? new RegExp(`\\s*-?\\s*${country}\\s?(?=[A-Z0-9]*\\d)[A-Z0-9]{3,4}$`) : null;
  return (code ? name.replace(code, '') : name).trim();
}

type Scan = CarrierEvent & { local_time: string; time: string; description: string };

function scanOf(raw: JsonObject): Scan {
  const clock = WALL_CLOCK.exec(text(raw.dateTime, 40))?.[1];
  const time = clock ? isoTime(clock, GLS_NL_ZONE) : null;
  if (!clock || !time) throw new SchemaError(PROVIDER, 'GLS Netherlands returned an invalid scan time');
  const [event, reason] = [integer(raw.eventNo), integer(raw.reasonNo)];
  if (event === null || reason === null) throw new SchemaError(PROVIDER, 'GLS Netherlands returned a scan without its event number');
  const code = glsNlCode(event, reason);
  const description = text(raw.eventReasonDescr);
  const country = /^[A-Z]{2}$/.test(text(raw.countryCode, 8)) ? text(raw.countryCode, 8) : '';
  const depot = depotName(raw.depotName, country);
  const stage = glsNlStage(code, integer(raw.state));
  return {
    time: time.iso,
    local_time: clock,
    time_zone: GLS_NL_ZONE,
    time_zone_basis: 'carrier',
    description,
    ...(depot ? { location: country ? `${depot}, ${country}` : depot } : country ? { location: country } : {}),
    provider_code: code,
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
  };
}

/** "Left the parcel center". */
const LEFT_DEPOT = glsNlCode(1, 0);

/**
 * The van leaving with the parcel: the departure from the round's own depot, the scan after the round on its day. It
 * is still the round, not a move to another depot.
 */
function leavesOnRound(scan: Scan, before: Scan | undefined): boolean {
  return scan.provider_code === LEFT_DEPOT && before?.stage === 'out_for_delivery'
    // A country alone names no depot.
    && scan.location !== undefined && !/^[A-Z]{2}$/.test(scan.location) && scan.location === before.location
    && scan.local_time.slice(0, 10) === before.local_time.slice(0, 10);
}

/** The ParcelShop or locker GLS left the parcel at: its name, then its street and town on their own lines. */
function pickupPoint(payload: JsonObject): string | null {
  const info = isRecord(payload.deliveryScanInfo) ? payload.deliveryScanInfo : {};
  const point = [info.parcelShop, info.apl].find(isRecord);
  if (!point) return null;
  const name = text(point.name1 ?? point.name, 120);
  if (!name) return null;
  const place = isRecord(point.location) ? point.location : {};
  const street = [text(place.street, 120), text(place.houseNo, 12), text(place.houseNoAddition, 12)].filter(Boolean).join(' ');
  const town = [text(place.zipCode, 12), text(place.city, 80)].filter(Boolean).join(' ');
  return street && town ? `${name}\n${street}\n${town}` : name;
}

/**
 * When the ParcelShop or locker is open: its spans by weekday, Sunday 0, where the page reads midnight to midnight as
 * closed, but on every day as never closed. Nothing for a point out of service, with a vacation or whose note tells other hours.
 */
function pointHours(payload: JsonObject, readAt: number): PickupHours | null {
  const info = isRecord(payload.deliveryScanInfo) ? payload.deliveryScanInfo : {};
  const point = [info.parcelShop, info.apl].find(isRecord);
  const place = isRecord(point?.location) ? point.location : {};
  const spans = Array.isArray(point?.businessHours) ? point.businessHours.filter(isRecord) : [];
  const closing = Boolean(point?.nextDateOpen) || (Array.isArray(point?.vacations) && point.vacations.length > 0);
  if (!point || point.isActive === false || point.isOnVacation === true || closing
    || /\d[:.]\d{2}|\d ?uur|openingstijd|gesloten/i.test([point.info1, point.info2, point.notes].map((note) => text(note, 500)).join(' '))) return null;
  const closed = (span: JsonObject) => span.openTime === '00:00' && span.closeTime === '00:00';
  if (spans.every(closed)) return null;
  const week = [1, 2, 3, 4, 5, 6, 0].map((weekday) => {
    const day = spans.filter((span) => span.dayOfWeek === weekday);
    return day.length ? dayHours(day.filter((span) => !closed(span)).map((span) => [span.openTime, span.closeTime] as const)) : null;
  });
  return pickupHours({ time_zone: pointTimeZone(place.country, place.zipCode), read_at: new Date(readAt).toISOString(), week });
}

/** What GLS writes above the recipient's name on a parcel sent to a locker: "the parcel is collected by:". */
const COLLECTED_BY = /^Pakket wordt opgehaald door:?$/i;

/**
 * The recipient: their own street above the postcode and town, wherever the
 * parcel goes, and the name on the driver's delivery list. For a ParcelShop or
 * a locker the list names that place, and a locker's address the recipient.
 */
function recipient(payload: JsonObject): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const info = isRecord(payload.addressInfo) ? payload.addressInfo : {};
  const home = isRecord(info.recipient) ? info.recipient : {};
  const to = isRecord(info.to) ? info.to : {};
  const list = isRecord(payload.deliveryListInfo) ? payload.deliveryListInfo : {};
  const listed = isRecord(list.address) ? list.address : {};
  const atPoint = list.isAPL === true || list.isParcelShop === true || Boolean(text(listed.parcelShopCustNo, 20));
  const name = text(home.name, 120) || (atPoint ? '' : text(listed.name, 120))
    || (COLLECTED_BY.test(text(to.name2, 80)) ? text(to.name3, 120) : '');
  const street = [text(home.street, 120), text(home.houseNo, 12), text(home.houseNoAdd, 12)].filter(Boolean).join(' ');
  const town = [text(home.zipcode, 12), text(home.city, 80)].filter(Boolean).join(' ');
  const address = [street, town].filter(Boolean).join('\n');
  return { ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}) };
}

/** Who signed for the parcel, once it is delivered. */
function signatory(payload: JsonObject): string {
  return isRecord(payload.deliveryScanInfo) ? text(payload.deliveryScanInfo.signedBy, 120) : '';
}

/** Who sent the parcel, as its label names them: the account it was booked on can be GLS's own for imports. */
function sender(payload: JsonObject): string {
  const info = isRecord(payload.addressInfo) ? payload.addressInfo : {};
  return isRecord(info.from) ? text(info.from.name, 120) : '';
}

/** Where the recipient lets GLS leave the parcel. The page drops it for one only the addressee may take. */
function safePlace(payload: JsonObject): string {
  const list = isRecord(payload.deliveryListInfo) ? payload.deliveryListInfo : {};
  return text(payload.services).includes('AddresseeOnlyService') ? '' : text(list.depositLocation, 120);
}

/** The label's sides in whole centimetres, in the order the page gives them. */
function dimensions(payload: JsonObject): string {
  const sides = [payload.length, payload.width, payload.height];
  return sides.every((side) => integer(side)) ? `${sides.join(' × ')} cm` : '';
}

/** The numbers of a shipment of several parcels. One of a single parcel only repeats that parcel's number. */
function shipment(payload: JsonObject): Pick<CarrierResult, 'shipment_number' | 'piece_numbers'> {
  const pieces = (Array.isArray(payload.parcels) ? payload.parcels : [])
    .map((parcel) => (isRecord(parcel) ? normalizeTrackingNumber(text(parcel.parcelNo, 32)) : ''));
  const number = normalizeTrackingNumber(text(payload.shipmentNo, 32));
  return number && pieces.length > 1 && pieces.every(Boolean) ? { shipment_number: number, piece_numbers: pieces } : {};
}

/** The delivery window GLS shows: its earliest and latest times, or the day alone when it gives one time at midnight. */
function estimate(payload: JsonObject): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const status = isRecord(payload.deliveryStatus) ? payload.deliveryStatus : {};
  const [from, to, at] = [text(status.etaTimestampMin, 40), text(status.etaTimestampMax, 40), text(status.etaTimestamp, 40)];
  if (from && to) return windowEstimate(from, to);
  return { expected_delivery: at ? windowEstimate(at, null).expected_delivery : null };
}

const TIME_LEFT = /^(?:(\d{1,3})\.)?(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/;

/**
 * The last day to collect at a ParcelShop. GLS gives the time left from the moment of its reply, all zeros when no
 * parcel waits, so the lookup's clock places it; the day alone stays the same between two lookups.
 */
function lastDay(payload: JsonObject, readAt: number): string | null {
  const left = TIME_LEFT.exec(text(payload.timeRemainingToCollectParcel, 40));
  if (!left) return null;
  const [days, hours, minutes, seconds] = left.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number];
  const ms = (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
  return ms > 0 ? DateTime.fromMillis(readAt + ms, { zone: GLS_NL_ZONE }).toISODate() : null;
}

function weight(payload: JsonObject): number | null {
  const value = payload.weighedWeight;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 10_000 ? value : null;
}

/**
 * GLS Netherlands' reply for one number and postcode: the parcel, filed under
 * its parcel number, GLS number and track ID, with its scans oldest first on
 * GLS's clocks, which carry no offset and are read in the Netherlands.
 */
export function parseGlsNl(payload: unknown, rawNumber: string, readAt = Date.now()): CarrierResult {
  const number = normalizeGlsNlNumber(rawNumber);
  if (!isRecord(payload) || !Array.isArray(payload.scans)) throw new SchemaError(PROVIDER, 'GLS Netherlands returned an unexpected reply');
  if (!identifiers(payload).includes(number)) throw new IndeterminateError(PROVIDER, 'GLS Netherlands answered for another parcel');
  if (payload.scans.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'GLS Netherlands returned an oversized history');
  const seen = new Set<string>();
  const scans: Scan[] = [];
  for (const raw of payload.scans) {
    if (!isRecord(raw)) throw new SchemaError(PROVIDER, 'GLS Netherlands returned an invalid scan');
    const scan = scanOf(raw);
    const key = JSON.stringify([scan.local_time, scan.provider_code, scan.description, scan.location ?? '']);
    if (seen.has(key)) continue;
    seen.add(key);
    scans.push(scan);
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  // Oldest first, as GLS lists them; scans at one clock keep GLS's order.
  const events = scans
    .map((scan, index) => ({ scan, index }))
    .sort((left, right) => Date.parse(right.scan.time) - Date.parse(left.scan.time) || right.index - left.index)
    .map(({ scan }) => scan);
  events.filter((event) => event.stage).forEach((event, index, all) => {
    if (leavesOnRound(event, all[index + 1])) event.stage = 'out_for_delivery';
  });
  const staged = events.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const newest = events[0]!;
  const country = text(payload.countryCode, 8);
  const ended = stage ? ENDED.has(stage) : false;
  const kilos = weight(payload);
  const point = pickupPoint(payload);
  const hours = stage === 'ready_for_pickup' && point ? pointHours(payload, readAt) : null;
  const signer = stage === 'delivered' ? signatory(payload) : '';
  const [from, place, sides] = [sender(payload), safePlace(payload), dimensions(payload)];
  // The label's number, and the one it has at GLS in other countries.
  const [label, abroad] = [payload.parcelNo, payload.gpNo].map((value) => normalizeTrackingNumber(text(value, 32)));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description || null,
    last_update: newest.time,
    ...(ended || stage === 'ready_for_pickup' ? { expected_delivery: null } : estimate(payload)),
    ...(stage === 'delivered' ? { delivered_at: staged!.time } : {}),
    ...(point && (stage === 'ready_for_pickup' || stage === 'delivered') ? { pickup_point: point } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...recipient(payload),
    ...(signer ? { signed_by: signer } : {}),
    ...(from ? { sender_name: from } : {}),
    ...(place ? { delivery_note: place } : {}),
    ...collectBy(stage, lastDay(payload, readAt)),
    ...(kilos !== null ? { weight_kg: kilos } : {}),
    ...(sides ? { dimensions_text: sides } : {}),
    ...(label ? { canonical_tracking_number: label } : {}),
    ...(abroad ? { international_tracking_number: abroad } : {}),
    ...shipment(payload),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    timezone: GLS_NL_ZONE,
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
