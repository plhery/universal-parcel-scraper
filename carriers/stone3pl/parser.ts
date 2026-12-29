import { DateTime } from 'luxon';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, countryCode, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { isJAndTGermanyCopy, jAndTGermanyCopyTime } from '../j-and-t-de/copies.js';
import { relaysJAndTAu } from '../j-and-t-au/status.js';
import { jAndTAuCopy, stone3plPlaced, stone3plScanStage } from './status.js';

export const PROVIDER = 'Stone3PL';
const NUMBER = /^(?=.*\d)[A-Z0-9]{4,40}$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/;
// The name after a delivery's signer label, up to the next clause.
const SIGNED_BY = /\b(?:signed(?: for)? by|signatory|received by)\b\s*[:\-–]?\s*([^,;\n]+)/i;

export function normalizeStone3plNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Stone3PL needs one alphanumeric tracking number');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 1000): string {
  const value = row[key];
  if (value == null) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Stone3PL returned an invalid ${key}`);
  return clean(value, maxLength);
}

function identity(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (value == null || value === '') return '';
  // Never truncate identity: a longer number with the same prefix is a different parcel.
  if (typeof value !== 'string' || value.length > 64) throw new SchemaError(PROVIDER, `Stone3PL returned an invalid ${key}`);
  const number = normalizeTrackingNumber(value);
  if (!NUMBER.test(number)) throw new SchemaError(PROVIDER, `Stone3PL returned an invalid ${key}`);
  return number;
}

/** A scan's wording, with the signer and the phone numbers it gives. */
export function stone3plWording(value: string): string {
  return clean(value.replace(/\s+([,;:.])/g, '$1'))
    .replace(/^[\s,;:\-–]+|[\s,;:\-–]+$/g, '');
}

/** Who signed for the parcel, as a delivery's wording names them. */
export function stone3plSigner(wording: string): string {
  const name = clean(SIGNED_BY.exec(wording)?.[1] ?? '', 100).replace(/[\s.]+$/, '');
  return /\p{L}/u.test(name) ? name : '';
}

function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const date = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!date || Number(match![4]) > 23 || Number(match![5]) > 59 || Number(match![6]) > 59) {
    throw new SchemaError(PROVIDER, 'Stone3PL returned an invalid scan time');
  }
  return `${date}T${match![4]!}:${match![5]!}:${match![6]!}`;
}

function code(value: unknown): number | undefined {
  if (value == null || value === '') return undefined;
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d{1,3}$/.test(value)) return Number(value);
  throw new SchemaError(PROVIDER, 'Stone3PL returned an invalid status code');
}

/** The public page's display buckets differ from its raw status codes. */
function displayStatus(row: Record<string, unknown>): number | undefined {
  const front = code(row.front_status);
  if (front !== undefined) return front;
  const raw = code(row.status);
  if (raw === 0 || raw === 1) return raw;
  if (raw === 2 || raw === 25) return 2;
  if (raw === 4) return 3;
  if (raw !== undefined && [3, 5, 6, 7, 8].includes(raw)) return 4;
  return undefined;
}

function scanRows(value: unknown, destination: boolean): unknown[] {
  if (Array.isArray(value)) {
    if (value.length > 500) throw new SchemaError(PROVIDER, 'Stone3PL returned an oversized history');
    return value;
  }
  // PHP can return a milestone object rather than the destination scan array.
  // A time alone is no scan; the tracking page does not render these objects.
  if (destination && isRecord(value) && Object.keys(value).length <= 500
    && Object.keys(value).every(key => /^-?\d+$/.test(key))) {
    return Object.values(value).filter(row => !(isRecord(row)
      && Object.keys(row).length === 1 && typeof row.t_time === 'string'));
  }
  throw new SchemaError(PROVIDER, 'Stone3PL returned an invalid scan history');
}

// The one row an old order is left with, clocked at the lookup itself: it says the history is gone, not where the parcel is.
const HISTORY_GONE = /^please contact customer service to view the details of this order\W*$/i;
// DHL eCommerce's rows in the United States: its town, state and country, then its wording in capitals.
const DHL_ECOMMERCE_US = /^([^,\d]{2,40}, [A-Z]{2}), US (?=[A-Z])[^a-z]+$/;
// The hub Stone3PL writes before a row of J&T Express Germany's, or "Delivered" and the hub.
const HUB_HEAD = /^[^【】]{1,60}?[ ,](?=【|Die Sendung\b|Ihr Paket\b)/u;
// J&T's words for its order data: the line writes this row itself, at the second it receives the parcel in China.
const ORDER_DATA = /^Die Auftragsdaten\b/i;

/**
 * When a scan happened, for the two partners whose rows the feed copies with their digits in UTC: DHL eCommerce's in
 * the United States, shown on its town's clock, and J&T Express Germany's in German, shown on Berlin's. Every other
 * row is a wall clock without a zone.
 */
function copiedAt(local: string, description: string): Pick<CarrierEvent, 'time' | 'location'> | null {
  const town = DHL_ECOMMERCE_US.exec(description)?.[1];
  if (town) {
    const place = locatePlace(town, { countries: ['US'] });
    const zone = (place?.country === 'US' && placeTimeZone(place)) || 'UTC';
    return { time: DateTime.fromISO(`${local}Z`).setZone(zone).toISO({ suppressMilliseconds: true })!, location: `${town}, US` };
  }
  const time = !ORDER_DATA.test(description) && isJAndTGermanyCopy(description.replace(HUB_HEAD, '')) ? jAndTGermanyCopyTime(local, '+00:00') : undefined;
  return time ? { time } : null;
}

// J&T Express Australia's own tracker gives the instants the copies' digits name on this clock, ten hours ahead of UTC all
// year, at Sydney's sites too.
const J_AND_T_AU_ZONE = 'Australia/Brisbane';

/** A scan the line copies from J&T Express Australia: its sentence at its site, dated there, on the site's own clock where it is known. */
function australianCopy(local: string, description: string): Pick<CarrierEvent, 'time' | 'location' | 'description'> | null {
  const copy = jAndTAuCopy(description);
  if (!copy) return null;
  const place = locatePlace(copy.site, { countries: ['AU'] });
  const zone = (place?.country === 'AU' && placeTimeZone(place)) || J_AND_T_AU_ZONE;
  return { time: DateTime.fromISO(`${local}+10:00`).setZone(zone).toISO({ suppressMilliseconds: true })!, location: copy.site, description: copy.words };
}

function scans(value: unknown, destination: boolean): CarrierEvent[] {
  const events: CarrierEvent[] = [];
  const rows: string[] = [];
  const history = scanRows(value, destination);
  // J&T Australia's when one row is in its own words, not only in a sentence other carriers write too.
  const australian = relaysJAndTAu(history.map(raw => jAndTAuCopy(isRecord(raw) ? stone3plWording(text(raw, 'text', 2000)) : '')?.words ?? ''));
  for (const raw of history) {
    if (!isRecord(raw)) throw new SchemaError(PROVIDER, 'Stone3PL returned an invalid scan');
    const timestamp = text(raw, 't_time', 80);
    const wording = text(raw, 'text', 2000);
    if (!timestamp || !wording) throw new SchemaError(PROVIDER, 'Stone3PL returned an incomplete scan');
    const local = wallClock(timestamp);
    const description = stone3plWording(wording);
    if (HISTORY_GONE.test(description)) continue;
    const providerCode = code(raw.status);
    if (!description) continue;
    rows.push(local);
    const staged = stone3plScanStage(description);
    const copied = (australian ? australianCopy(local, description) : null) ?? copiedAt(local, description);
    // A row copied from YunExpress opens with its place, whose clock it is on: "TOWN, STATE NAME, CC Start Customs Clearance".
    const placed = copied ? undefined : stone3plPlaced(description);
    events.push({ description: placed?.words ?? description, ...(copied ?? { local_time: local, ...(placed ? { location: placed.place } : {}) }),
      ...(providerCode === undefined ? {} : { provider_code: String(providerCode) }),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  // Retain each stream's order; its wall clocks can belong to several countries.
  if (rows.length > 1 && rows[0]! < rows.at(-1)!) events.reverse();
  return events;
}

const HOME_ZONE = 'Asia/Shanghai';
// The line's scans from the landing on, on the destination's clock.
const LANDED = /\bdesti?nation\b|\bimport\b|\bparcel arrival$/i;
// DHL eCommerce's label and its wait for the parcel name its town days before the parcel leaves China.
const AWAITED = / (?:LABEL CREATED|EN ROUTE TO DHL ECOMMERCE OR AWAITING PROCESSING)$/;

/**
 * The scans, newest first, with those before the landing dated on the line's own clock in China when a later one names
 * its town: a scan without a place would otherwise be read on that town's clock.
 */
function beforeLanding(events: readonly CarrierEvent[]): CarrierEvent[] {
  const located = events.map(event => Boolean(event.location));
  const placed = events.map((event, index) => located[index]! && !AWAITED.test(event.description ?? '')).lastIndexOf(true);
  const landing = events.map(event => LANDED.test(event.description ?? '')).lastIndexOf(true);
  return events.map((event, index) => {
    const home = located.includes(true) && index > Math.max(placed, landing) && event.local_time ? isoTime(event.local_time, HOME_ZONE) : null;
    return home ? { ...event, time: home.iso, time_zone: HOME_ZONE, time_zone_basis: 'carrier' } : event;
  });
}

export function parseStone3pl(payload: unknown, raw: string): CarrierResult {
  const number = normalizeStone3plNumber(raw);
  if (!isRecord(payload) || code(payload.code) === undefined) throw new SchemaError(PROVIDER, 'Stone3PL returned an invalid envelope');
  if (code(payload.code) !== 0) throw new IndeterminateError(PROVIDER, 'Stone3PL did not complete the lookup');
  const data = payload.data;
  if (!isRecord(data) || !Array.isArray(data.all_data) || data.all_data.length > 40) {
    throw new SchemaError(PROVIDER, 'Stone3PL returned an invalid shipment list');
  }
  const matches = data.all_data.filter(row => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Stone3PL returned an invalid shipment');
    const main = identity(row, 'number');
    if (!main) throw new SchemaError(PROVIDER, 'Stone3PL returned a shipment without its number');
    return [main, identity(row, 'true_track_number'), identity(row, 'tracking_number')].includes(number);
  });
  if (matches.length !== 1) throw new IndeterminateError(PROVIDER, 'Stone3PL did not return one matching shipment');
  const shipment = matches[0] as Record<string, unknown>;
  const origin = scans(shipment.track_info, false);
  const destination = scans(shipment.track_last, true);
  const seen = new Set<string>();
  // The website presents destination history first, then the origin's history.
  const events = beforeLanding([...destination, ...origin].filter(event => {
    const key = JSON.stringify([event.local_time ?? event.time, event.description]);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }));
  const display = displayStatus(shipment);
  if (display === 0) {
    if (events.length) throw new IndeterminateError(PROVIDER, 'Stone3PL returned conflicting shipment information');
    throw new NotFoundError(PROVIDER);
  }
  // The overall transit bucket also covers electronic pre-advice. Prefer its actual scans.
  const headline: Stage | undefined = display === 2 ? 'ready_for_pickup' : display === 3 ? 'delivered'
    : display === 4 ? 'exception' : undefined;
  const newest = events[0];
  // An old order keeps the page's bucket without the scans that led to it.
  const gone = !newest && HISTORY_GONE.test(stone3plWording(text(shipment, 'track_desc', 2000)));
  if (!newest && !(gone && headline)) throw new NoHistoryError(PROVIDER);
  const staged = events.find(event => event.stage);
  const stage = headline ?? (staged?.stage as Stage | undefined) ?? (display === 1 ? 'in_transit' : undefined);
  const source = headline ? 'carrier_map' : staged?.stage_source ?? 'carrier_map';
  const partnerNumber = identity(shipment, 'true_track_number') || identity(shipment, 'tracking_number');
  const partnerName = text(shipment, 'carrier_name_en', 200) || text(shipment, 'carrier_name', 200)
    || text(shipment, 'shipping_flat_name_en', 200);
  const partner = partnerName ? carrierIdFromName(partnerName) : undefined;
  const country = countryCode(text(shipment, 'destination_country', 100));
  const from = countryCode(text(shipment, 'departure_country_code', 100));
  const method = text(shipment, 'shipping_method', 80);
  // The site's own name stands there for want of a service.
  const service = /^stone ?3pl(?:\.com)?$/i.test(method) ? '' : method;
  const canonical = identity(shipment, 'number');
  const summary = stone3plWording(text(shipment, 'track_desc', 2000));
  const signer = stage === 'delivered'
    ? stone3plSigner(events.find(event => event.stage === 'delivered')?.description ?? '') || stone3plSigner(summary)
      // Some rows say who signed and nothing else, beside the delivery's own.
      || events.map(event => stone3plSigner(event.description ?? '')).find(Boolean) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: summary || newest!.description!,
    last_update: newest?.time ?? null, ...(newest?.time && !newest.local_time ? {} : { last_update_local: newest?.local_time ?? null }), expected_delivery: null,
    ...(headline && !events.some(event => event.stage === headline) ? { summary_only: true } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(from ? { origin_country: from } : {}),
    ...(service ? { service_name: service } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(canonical !== number ? { canonical_tracking_number: canonical } : {}),
    ...(partnerNumber && partnerNumber !== canonical ? { delivery_tracking_number: partnerNumber } : {}),
    ...(partner && partner !== 'stone3pl' && partner !== 'unknown' ? { delivery_carrier: partner } : {}),
    events,
  };
}
