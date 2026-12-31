import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { carrierIdFromName, carrierIdFromPartner } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { USPS_ROUTING_BARCODE, uspsPackageIdentifier } from '../../core/detection/usps.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { firstOccurrence, sharedClockZone, usStateTimeZone } from '../../core/time/index.js';
import { cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { alpha3Country } from '../../places/alpha3.js';
import { countryZones } from '../../places/zones.js';
import { mailamericasWayBack } from '../mailamericas/status.js';
import { postnlRecordZone } from '../spring-gds/adapter.js';
import { postnlCustomsZone } from '../spring-gds/clock.js';
import { EPOST_GLOBAL_DPD_ZONE, EPOST_GLOBAL_GLS_ZONE, EPOST_GLOBAL_ROYAL_MAIL_ZONE, epostGlobalFacilityScan, epostGlobalNotice, epostGlobalLabelDay, epostGlobalLabelZone, epostGlobalOwnRow, epostGlobalScansBeforeReturn, epostGlobalStage, epostGlobalUspsZone } from './status.js';

export const PROVIDER = 'ePost Global';
// A delivered parcel's reply is up to a hundred kilobytes: its history twice,
// as data and as rendered rows.
export const EPOST_GLOBAL_MAX_BYTES = 1024 * 1024;
// EPG and ten to fifteen digits, of which current labels print fifteen, or RR Donnelley's initials and fifteen.
const NUMBER = /^(?:EPG\d{10,15}|RRD\d{15}|[A-Z]{2}\d{9}US)$/;
// The page's call that shows a card's details: its scans, the card's index,
// the number asked, the partner's number and the shipment's details.
const CALL = /^transactionDetails\('(.*?)','(\d+)','([^']*)', '([^']*)', '(.*)'\)$/s;
// The tracker's notice on the card of a number it has no shipment for.
const NOT_TRACKED = /We haven.t received any tracking updates/;
// A browser check, which the site has not been seen to send.
const CHALLENGE = /captcha|cf-turnstile|_cf_chl_opt|<title>\s*(?:Just a moment|Attention Required)/i;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,7})?$/;
// A processing center's place: its town and state ("Itasca IL").
const FACILITY = /^[A-Za-z][A-Za-z .'-]{0,60} ([A-Z]{2})$/;
// States split between zones, where the state does not tell the clock.
const SPLIT_STATES = new Set(['AK', 'FL', 'ID', 'IN', 'KS', 'KY', 'MI', 'ND', 'NE', 'NV', 'OR', 'SD', 'TN', 'TX']);
// Partners whose names the catalog does not know. Spring's PostNL service is
// tracked by spring-gds under the same number. DPD's European network takes a
// DPD parcel number, which ePost Global links to DPD Germany's tracker; that
// tracker follows the parcel into the country whose DPD unit delivers it. GLS's
// takes a GLS parcel number, which GLS Germany's reads through the group's service.
const VENDORS: ReadonlyMap<string, string> = new Map([['SPRING POST NL', 'spring-gds'], ['DPD EU', 'dpd-de']]);
// GLS's European network, whose tracking runs on Central European time wherever the depot is.
const GLS_EUROPE = /^GLS ?EU(?:ROPE)?$/i;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** An ePost Global number; anything else is a number the tracker is not asked for. */
export function normalizeEpostGlobalNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'ePost Global numbers are EPG and ten to fifteen digits, RRD and fifteen, or a USPS code ending in US');
  return number;
}

/** An optional text field; an object or array is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `ePost Global returned an invalid ${key}`);
  return cleanScalar(value, maxLength);
}

// A British postcode a partner writes after the town ("Hubton GB1 9ZZ").
const UK_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/;

/**
 * A scan's place up to its first word holding a digit, where partners put a
 * postcode, a depot number or a street address. A dash is no place, and a
 * country named twice is named once. The customs release at "AMSTERDAM" is its European
 * gateway's, which the name alone could put in New York State, so its country follows.
 */
function placeOf(raw: string): string {
  const words: string[] = [];
  for (const word of raw.split(' ')) {
    if (/\d/.test(word)) break;
    words.push(word);
  }
  const parts = words.join(' ').split(',').map((part) => part.trim()).filter(Boolean);
  const place = parts.filter((part, index) => part !== parts[index - 1]).join(', ');
  if (/^amsterdam$/i.test(place)) return `${place}, NL`;
  return /^[-.\s]*$/.test(place) ? '' : place;
}

// Maersk's rows and the airline's before them name the country by its three-letter code ("Almere, NLD").
const THREE_LETTER_COUNTRY = /, ([A-Z]{3})$/;

/** The clock of a row whose place ends in a country's three-letter code, when the whole country keeps one at the time. */
function countryZone(place: string, stamp: string): string | null {
  const country = alpha3Country(THREE_LETTER_COUNTRY.exec(place)?.[1] ?? '');
  return country ? sharedClockZone(countryZones(country), stamp) : null;
}

/** The zone of a processing center's scan: the clock of the center's state. */
function facilityZone(description: string, place: string): string | null {
  if (!epostGlobalFacilityScan(description)) return null;
  const state = FACILITY.exec(place)?.[1];
  return state && !SPLIT_STATES.has(state) ? usStateTimeZone(state) : null;
}

// USPS's international service center as its own feed of these scans names it ("ISC LOS ANGELES CA (USPS)").
const USPS_SERVICE_CENTER = /^ISC [A-Z .'-]{1,60} ([A-Z]{2}) \(USPS\)$/;

/**
 * The zone of a USPS scan in the United States: Central time, except for a row that names the international service center,
 * which has the center's own digits. The same arrival comes under both names, and USPS's own row agrees with both so.
 */
function uspsZone(description: string, place: string): string | null {
  const central = epostGlobalUspsZone(description);
  const state = central && USPS_SERVICE_CENTER.exec(place)?.[1];
  return state && !SPLIT_STATES.has(state) ? usStateTimeZone(state) : central;
}

type ScanClock = Pick<CarrierEvent, 'time' | 'local_time' | 'time_zone' | 'time_zone_basis'>;

/**
 * A scan's clock: an instant in the center's zone, or in the partner's for a
 * row on its clock (PostNL's own records, GLS's, DPD's and Royal Mail's rows, USPS's in the United States, Maersk's and
 * MailAmericas' labels, a row that names its country), else the wall clock as stamped.
 */
function clockOf(stamp: string, zone: string | null, partner: string | null): ScanClock {
  const wall = WALL_CLOCK.exec(stamp)?.[1];
  if (!wall || !DateTime.fromISO(wall, { zone: 'utc' }).isValid) {
    throw new SchemaError(PROVIDER, 'ePost Global returned an invalid scan time');
  }
  const reading = zone ?? partner;
  if (!reading) return { local_time: wall };
  const time = firstOccurrence(DateTime.fromISO(wall, { zone: reading })).toISO({ suppressMilliseconds: true });
  if (!time) throw new SchemaError(PROVIDER, 'ePost Global returned an invalid scan time');
  return zone ? { time } : { local_time: wall, time, time_zone: reading, time_zone_basis: 'carrier' };
}

// PostNL's customs stamps by code, in its own feed's words, which name their clock (`postnlCustomsZone`). ePost Global
// words them its own way, places them in the Netherlands and keeps the digits.
const POSTNL_CUSTOMS: ReadonlyMap<string, string> = new Map([
  ['6010', 'Pre-declaration of the item has been received by customs'],
  ['6060', 'Item is cleared by customs'],
  ['6061', 'Duties and Taxes confirmed by customs'],
]);

/**
 * The zone of a record Spring's PostNL service keeps without a country, which
 * ePost Global places in the shipper's country or nowhere: PostNL's own clock.
 */
function postnlZone(code: string, place: string, origin: string | null, description: string, stamp: string): string | null {
  if (!origin) return null;
  const customs = POSTNL_CUSTOMS.get(code);
  if (customs) return postnlCustomsZone(customs, stamp);
  return (!place || place === origin) && /^\d{1,8}$/.test(code) && !epostGlobalOwnRow(description) ? postnlRecordZone(code) : null;
}

function projectScan(row: unknown, origin: string | null, partnerZone: string | null): { key: string; event: CarrierEvent } | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'ePost Global returned an invalid scan');
  const description = text(row, 'Event');
  if (!description) return null;
  const stamp = text(row, 'EventDT', 64);
  const named = text(row, 'Loc', 200);
  const place = placeOf(named);
  const postcode = text(row, 'Zip', 16) || UK_POSTCODE.exec(named)?.[0];
  const location = [place, postcode].filter(Boolean).join(', ');
  const code = text(row, 'ECode', 32);
  const staged = epostGlobalStage(description, code);
  const zone = postnlZone(code, place, origin, description, stamp)
    ?? (epostGlobalOwnRow(description) ? null : partnerZone)
    ?? uspsZone(description, place) ?? epostGlobalLabelZone(code) ?? countryZone(place, stamp);
  const event: CarrierEvent = {
    ...epostGlobalLabelDay(description, stamp) ?? clockOf(stamp, facilityZone(description, place), zone),
    description,
    ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    ...(mailamericasWayBack(code) ? { return_state: 'under_way' } : {}),
  };
  return { key: JSON.stringify([stamp, description, location, code]), event };
}

/** The delivering partner: one the catalog knows by name, whose link, if any, is its own. */
function deliveryPartner(vendor: string, url: string): string | undefined {
  const mapped = GLS_EUROPE.test(vendor) ? 'gls-de' : VENDORS.get(vendor.toUpperCase());
  if (mapped) return mapped;
  const named = vendor ? carrierIdFromName(vendor) : undefined;
  return named && named !== 'epost-global' && carrierIdFromPartner(vendor, url) === named ? named : undefined;
}

/** The partner's number, without the recipient's ZIP code a USPS routing barcode opens with. */
function partnerNumber(raw: string, number: string): string | undefined {
  const compact = normalizeTrackingNumber(raw);
  const code = USPS_ROUTING_BARCODE.test(compact) ? uspsPackageIdentifier(compact) ?? '' : compact;
  return /^[A-Z0-9]{4,40}$/.test(code) && code !== number ? code : undefined;
}

/**
 * The HTML fragment `POST /TrackingShipment/ShipmentData` answers: one card
 * per number asked, whose click handler carries the shipment's details as
 * JSON. The tracker also finds a shipment by its partner's number, so the
 * details count only when their own number is the one asked for. The master
 * air waybill and the customer reference are never read.
 */
export function parseEpostGlobal(html: string, raw: string): CarrierResult {
  const number = normalizeEpostGlobalNumber(raw);
  const $ = load(html);
  const cards = $('div[id^="tracking-card"]');
  if (!cards.length) {
    if (CHALLENGE.test(html)) throw new ChallengeError(PROVIDER, 'ePost Global answered with a browser check');
    throw new SchemaError(PROVIDER, 'ePost Global returned a page without a shipment card');
  }
  if (cards.length > 1) throw new SchemaError(PROVIDER, 'ePost Global returned several shipments');
  const call = CALL.exec(cards.attr('onclick') ?? '');
  if (!call) throw new SchemaError(PROVIDER, 'ePost Global returned a card without its details');
  if (normalizeTrackingNumber(call[3]!) !== number) throw new SchemaError(PROVIDER, 'ePost Global answered for another number');
  if (!call[5]) {
    if (NOT_TRACKED.test(cards.text())) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'ePost Global returned a card without details');
  }

  let details: unknown;
  try {
    details = JSON.parse(call[5]);
  } catch (cause) {
    throw new SchemaError(PROVIDER, 'ePost Global returned details that are not JSON', { cause });
  }
  if (!isRecord(details)) throw new SchemaError(PROVIDER, 'ePost Global returned invalid details');
  const track = normalizeTrackingNumber(text(details, 'Track', 64));
  if (normalizeTrackingNumber(text(details, 'Ref', 64)) !== number) {
    // Found by another number of the shipment: its partner's, which is not ePost Global's own.
    if (track === number) throw new IndeterminateError(PROVIDER, 'ePost Global found another shipment by its partner number');
    throw new SchemaError(PROVIDER, 'ePost Global returned another shipment');
  }
  const rows = details.Events;
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'ePost Global returned a shipment without scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'ePost Global returned an oversized history');

  const vendor = text(details, 'Vendor', 80);
  const partner = deliveryPartner(vendor, text(details, 'VendorTrackingUrl', 500) || text(details, 'VendorBaseUrl', 500));
  // The shipper's country, where ePost Global places the records Spring's PostNL service keeps without one.
  const shipper = text(details, 'OCt', 8).toUpperCase();
  const origin = VENDORS.get(vendor.toUpperCase()) === 'spring-gds' && /^[A-Z]{2}$/.test(shipper) ? shipper : null;
  // GLS's rows, even one placed at its gateway in the United States, on GLS's clock; DPD's European network's, the
  // customs release at Amsterdam among them, on Central European time; Royal Mail's, which its British partner dates,
  // on the United Kingdom's.
  const partnerZone = GLS_EUROPE.test(vendor) ? EPOST_GLOBAL_GLS_ZONE
    : VENDORS.get(vendor.toUpperCase()) === 'dpd-de' ? EPOST_GLOBAL_DPD_ZONE
      : partner === 'royal-mail' ? EPOST_GLOBAL_ROYAL_MAIL_ZONE : null;
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    const scan = projectScan(row, origin, partnerZone);
    if (!scan || seen.has(scan.key)) continue;
    seen.add(scan.key);
    events.push(scan.event);
  }
  // The details are the shipment's label data: ePost Global holds the shipment before its first scan.
  if (!events.length) throw new NoHistoryError(PROVIDER, 'ePost Global has no scans for the shipment yet', { reason: 'listed' });

  // The reply lists scans newest first by their stamps. Partner clocks are not
  // instants, so its order stands. A receipt after the parcel moved on is the
  // partner's, not its acceptance.
  let moved = false;
  let before: Stage = 'registered';
  const oldestFirst = [...events].reverse();
  const outbound = epostGlobalScansBeforeReturn(oldestFirst.map((event) => event.description!));
  for (const [index, event] of oldestFirst.entries()) {
    // A notice keeps the stage of the row before it.
    if (epostGlobalNotice(event.description!, event.provider_code)) {
      delete event.location;
      Object.assign(event, { stage: before, stage_source: 'none' });
      continue;
    }
    const stage = event.stage as Stage | undefined;
    if (stage === 'accepted' && moved) Object.assign(event, { stage: 'in_transit', stage_source: 'carrier_map' });
    if (stage && !['registered', 'accepted', 'exception'].includes(stage)) moved = true;
    if (stage && index >= outbound) Object.assign(event, { ...onReturnLeg(stage), stage_source: 'carrier_map' });
    if (event.stage) before = event.stage as Stage;
  }
  // A partner's label data, listed by the digits of its own clock, can stand above a later scan: the newest scan is told.
  const newest = events.find((event) => !epostGlobalLabelZone(event.provider_code ?? '')) ?? events[0]!;
  // A partner's announcement after ePost Global shipped the parcel is no step back, and a notice moves nothing.
  const staged = events.filter((event) => event.stage && event.stage_source !== 'none');
  const current = staged.find((event) => event.stage !== 'registered') ?? staged[0];
  const stage = current?.stage as Stage | undefined;
  const delivery = partnerNumber(track, number);
  const country = text(details, 'DC', 8).toUpperCase();
  const postcode = text(details, 'Zipcode', 16);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(partner ? { delivery_carrier: partner } : {}),
    ...(delivery ? { delivery_tracking_number: delivery } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(postcode ? { receiver_address: postcode } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
