import { DateTime } from 'luxon';
import { namedPartner } from '../../core/catalog/partners.js';
import { IndeterminateError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime, usStateTimeZone } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { shipbobRequestNumber } from './number.js';
import { shipbobPlaces, type ShipbobPlace } from './place.js';
import { shipbobStage } from './status.js';

export const PROVIDER = 'ShipBob';
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
/** The clock of the days ShipBob estimates before a scan names a state: that of its head office. */
const HOME_ZONE = 'America/Chicago';
const REPEAT_MS = 2 * 60_000;
const ROUND_START_MS = 60 * 60_000;

type Row = Record<string, unknown>;

/** An optional text field; anything but a string is a changed reply. */
function text(row: Row, key: string, maxLength: number): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `ShipBob returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** Amazon Shipping's codes in place of words: "ArrivedAtCarrierFacility, ArrivedAtLocalFacility". */
const CODES = /^(?=.*[a-z][A-Z])[A-Z][A-Za-z]+(?:, [A-Z][A-Za-z]+)*$/;
const CODE_WORDS: ReadonlyMap<string, string> = new Map([
  ['ReadyForReceive', 'Shipment information received'], ['PickupDone', 'Shipment picked up'],
]);

/** A scan's words. Of two codes that open alike, the second says more: "Delivered, DeliveredToPorch" is "Delivered to porch". */
export function shipbobWords(message: string): string {
  if (!CODES.test(message)) return message;
  const said = message.split(', ').map((code) => CODE_WORDS.get(code) ?? code.replace(/(?<=[a-z])[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`));
  const opening = (words: string | undefined) => words?.split(' ')[0];
  return said.filter((words, index) => opening(words) !== opening(said[index + 1]))
    .map((words, index) => (index ? words.charAt(0).toLowerCase() + words.slice(1) : words)).join(', ');
}

interface Scan { step: string; words: string; place: ShipbobPlace; timestamp: number; time: string }

/** USPS's sentence behind the round it goes out on: "Out for Delivery, Expected Delivery Between 9:45am and 1:45pm". */
const ANNOUNCED = /, Expected Delivery\b.*$/i;

/**
 * The scans without their copies. ShipBob lists some of the last-mile carrier's scans two or three times at one instant:
 * again without its words, with the parcel's destination in place of the scan's own place, or without USPS's window; and
 * one again without its place seconds away. The first listed is the fullest.
 */
function withoutCopies(scans: readonly Scan[]): Scan[] {
  const key = ({ step, words }: Scan) => `${step}\n${words.replace(ANNOUNCED, '').toLowerCase()}`;
  return scans.filter((scan, index) => !scans.some((other, at) => {
    if (other === scan) return false;
    if (other.timestamp === scan.timestamp && other.step === scan.step && !scan.words) return Boolean(other.words) || at < index;
    if (key(other) !== key(scan)) return false;
    if (other.timestamp === scan.timestamp) return at < index;
    return !scan.place.text && Boolean(other.place.text) && Math.abs(other.timestamp - scan.timestamp) <= REPEAT_MS;
  }));
}

function scansOf(history: unknown): Scan[] {
  if (history === null || history === undefined) return [];
  if (!Array.isArray(history) || history.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'ShipBob returned an invalid history');
  const rows = history.map((row: unknown) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'ShipBob returned an invalid scan');
    const step = text(row, 'display_name', 80);
    const clock = explicitOffsetTime(row.timestamp);
    if (!step || !clock) throw new SchemaError(PROVIDER, 'ShipBob returned a scan without its step or its time');
    return { step, words: shipbobWords(text(row, 'message', 500)), location: text(row, 'location', 250),
      timestamp: clock.timestamp, time: clock.iso.replace(/\.\d+(?=[+-]|Z$)/, '') };
  });
  const places = shipbobPlaces(rows.map(({ location }) => location));
  const scans = rows.map(({ step, words, timestamp, time }, index) => ({ step, words, timestamp, time, place: places[index]!, index }))
    .sort((left, right) => right.timestamp - left.timestamp || left.index - right.index);
  return withoutCopies(scans);
}

function eventOf({ step, words, time, place }: Scan): CarrierEvent {
  const staged = shipbobStage(step, words);
  return { time, description: words || step, provider_code: step, ...(place.text ? { location: place.text } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
}

/** Amazon's van leaves its station right after the scan that puts the parcel on it: that departure is the round's. */
function readRoundStart(scans: readonly Scan[], events: readonly CarrierEvent[]): void {
  events.forEach((event, index) => {
    const loaded = scans[index + 1], scan = scans[index]!;
    if (loaded && scan.words === 'Departed' && events[index + 1]!.stage === 'out_for_delivery' && scan.place.text === loaded.place.text
      && scan.timestamp - loaded.timestamp <= ROUND_START_MS) event.stage = 'out_for_delivery';
  });
}

const WINDOW = /\bExpected Delivery Between (\d{1,2}):(\d{2})([ap])m and (\d{1,2}):(\d{2})([ap])m$/i;
const clock = (hour: string, minute: string, half: string) =>
  `${String((Number(hour) % 12) + (half.toLowerCase() === 'p' ? 12 : 0)).padStart(2, '0')}:${minute}`;

/**
 * The day the parcel is expected, on the clock of the newest scan's state, with the hours USPS announces for the round of
 * that day. SpeedX's estimate is a day alone, written as its midnight. A day the scans have passed is spent.
 */
function estimate(payload: Row, carrier: string, scans: readonly Scan[], events: readonly CarrierEvent[]): string | null {
  const zone = scans.map(({ place }) => usStateTimeZone(place.state)).find(Boolean) ?? HOME_ZONE;
  const localDay = (timestamp: number) => DateTime.fromMillis(timestamp, { zone }).toISODate()!;
  const eta = explicitOffsetTime(payload.eta);
  if (payload.eta && !eta) throw new SchemaError(PROVIDER, 'ShipBob returned an invalid estimate');
  const planned = !eta ? null : carrier === 'SpeedX' && /T00:00:00(?:\.0+)?Z$/.test(eta.iso) ? eta.iso.slice(0, 10) : localDay(eta.timestamp);
  const hours = events[0]!.stage === 'out_for_delivery' ? WINDOW.exec(scans[0]!.words) : null;
  const day = hours ? localDay(scans[0]!.timestamp) : planned;
  if (!day || !isDayAhead(day, events, (event) => localDay(Date.parse(event.time!)))) return null;
  const [from, to] = hours ? [clock(hours[1]!, hours[2]!, hours[3]!), clock(hours[4]!, hours[5]!, hours[6]!)] : [];
  return from && to && from < to ? `${day} ${from}–${to}` : day;
}

/** The last-mile carriers ShipBob writes in one word, or names otherwise than they do. */
const NAMES: ReadonlyMap<string, string> = new Map([
  ['APC LAX', 'APC Postal Logistics'], ['APC NJ', 'APC Postal Logistics'], ['APC ORD', 'APC Postal Logistics'], ['AustraliaPost', 'Australia Post'],
  ['BetterTrucks', 'Better Trucks'], ['CanadaPost', 'Canada Post'], ['CirroECommerce', 'Cirro eCommerce'], ['DhlEcs', 'DHL eCommerce'],
  ['DHLeCommerce', 'DHL eCommerce'], ['DPDUK', 'DPD UK'], ['EPOSTGLOBAL', 'ePost Global'], ['FedExSmartPost', 'FedEx SmartPost'], ['OSMWorldwide', 'OSM Worldwide'], ['RoyalMail', 'Royal Mail'],
  ['UPSMailInnovations', 'UPS Mail Innovations'], ['UPSMI', 'UPS Mail Innovations'], ['UPSSurePost', 'UPS SurePost'],
]);

/**
 * The last-mile carrier with its service: "USPS Ground Advantage". A level that is a code ("DGD") is left out, and GOFO's
 * "GOFO Parcel Pickup" loses the pickup, which is ShipBob's own handover to GOFO, not the recipient's errand.
 */
function serviceName(carrier: string, level: string): string {
  const name = NAMES.get(carrier) ?? carrier;
  const service = /^[A-Z\d]+$/.test(level) ? '' : level.replace(/ Pickup$/, '');
  return service.toLowerCase().startsWith(name.toLowerCase()) ? service : [name, service].filter(Boolean).join(' ');
}

/** The last-mile carrier and its own number for the parcel, where the catalog has that carrier. */
function lastMile(payload: Row, carrier: string, newest: ShipbobPlace): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const number = text(payload, 'carrier_tracking_number', 64);
  if (!carrier || !number) return {};
  const website = text(payload, 'lastmile_tracking_url', 1_000);
  // Amazon's open tracker for parcels of other shops; the number alone names Amazon's own, which only a buyer's account shows.
  if (/^https:\/\/track\.amazon\.com\/tracking\//.test(website)) return { delivery_carrier: 'amazon-shipping', delivery_tracking_number: number };
  const abroad = newest.american === false ? countryCode(newest.text.slice(newest.text.lastIndexOf(',') + 1).trim()) : null;
  const named = (country: string) => namedPartner('shipbob', carrier, website, number, country);
  const id = (abroad ? named(abroad) : undefined) ?? named('US');
  return id ? { delivery_carrier: id, delivery_tracking_number: number } : {};
}

/** When the parcel was delivered: the first of the deliveries its history ends with. */
function deliveryTime(events: readonly CarrierEvent[]): string | undefined {
  const staged = events.filter(({ stage }) => stage);
  const before = staged.findIndex(({ stage }) => stage !== 'delivered');
  return (before < 0 ? staged.at(-1) : staged[before - 1])?.time ?? undefined;
}

// Where a delivery says the parcel was left: "Delivered, In/At Mailbox", "Delivered, Door/Yard. …", "Delivered to porch"; not who took it.
const LEFT_AT = /^Delivered(?:, (?!signed\b|individual\b|to )([^.]{2,60})(?:\.|$)| to ((?:front |rear )?(?:porch|door|doorstep|garage|garden|shed|mail ?room|mail slot|mail ?box))$)/i;

/** Whether an HTTP 400 says that the number is none of ShipBob's by its form. */
export const refusesFormat = (payload: unknown): boolean => isRecord(payload) && typeof payload.message === 'string'
  && /\binvalid tracking number\b/i.test(payload.message);

/** The shop's name in the reply that dresses the page as the shop's. */
export function parseShipbobShop(payload: unknown): string {
  return isRecord(payload) && typeof payload.title === 'string' ? clean(payload.title, 120) : '';
}

export function parseShipbob(payload: unknown, raw: string): CarrierResult {
  const number = shipbobRequestNumber(raw);
  if (!isRecord(payload) || typeof payload.tracking_id !== 'string') throw new SchemaError(PROVIDER, 'ShipBob returned a reply without a parcel');
  if (payload.tracking_id.toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'ShipBob answered for another parcel');
  const scans = scansOf(payload.history);
  const carrier = text(payload, 'lastmile_carrier', 80);
  const partner = lastMile(payload, carrier, scans.find(({ place }) => place.text)?.place ?? { text: '' });
  // A label can stand under the last-mile carrier's number before that carrier, or ShipBob, reports a scan.
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'ShipBob lists the parcel but holds no scan yet', { reason: 'listed',
    ...(partner.delivery_carrier && partner.delivery_tracking_number
      ? { deliveryCarrier: partner.delivery_carrier, deliveryTrackingNumber: partner.delivery_tracking_number } : {}) });

  const events = scans.map(eventOf);
  readRoundStart(scans, events);
  const newest = events[0]!;
  const staged = events.find(({ stage }) => stage);
  const stage = staged?.stage as Stage | undefined;
  const service = carrier ? serviceName(carrier, text(payload, 'lastmile_service_level', 80)) : '';
  const deliveredAt = stage === 'delivered' ? deliveryTime(events) : undefined;
  const left = stage === 'delivered' ? LEFT_AT.exec(staged!.description!) : null;
  const note = left?.[1] ?? left?.[2];
  const ended = stage === 'delivered' || stage === 'returned' || stage === 'ready_for_pickup';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: ended ? null : estimate(payload, carrier, scans, events),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(service ? { service_name: service } : {}),
    ...(note ? { delivery_note: note.charAt(0).toUpperCase() + note.slice(1) } : {}),
    ...partner,
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
