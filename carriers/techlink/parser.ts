import { DateTime } from 'luxon';
import { isFreightwaysGlobalLabel } from '../../core/detection/freightwaysGlobal.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { airportTimeZone } from '../../places/index.js';
import { keepsZone } from '../../places/zones.js';
import { hualeiLeftAt } from '../gzyl/usps-rows.js';
import { jAndTAuRelayedStage, relaysJAndTAu } from '../j-and-t-au/status.js';
import { SWIFTX_DOOR } from '../swiftx/status.js';
import { techlinkStage } from './status.js';

export const PROVIDER = 'Techlink';
// A reply is a few kilobytes.
export const TECHLINK_MAX_BYTES = 256 * 1024;

// ZHPHD, the date as six digits, six more digits and ML.
const NUMBER = /^ZHPHD\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{6}ML$/;
// The delivering carrier's number.
const PARTNER_NUMBER = /^(?=.*\d)[A-Z0-9]{4,40}$/;
// "2029-12-14 18:35:22", the scan's wall clock.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const COUNTRY = /^[A-Z]{2}$/;
// The entry's word for an order the tracker does not have.
const NO_ORDER = '无订单信息';
const BEIJING = 'Asia/Shanghai';
const SYDNEY = 'Australia/Sydney';
const AUCKLAND = 'Pacific/Auckland';
const LONDON = 'Europe/London';
// A scan abroad worded with its centre in brackets: "【Example center】Received.".
const BRACKETED = /^【[^】]+】/;
// SwiftX's numbers, and its own sites as Techlink relays them: "LAX HUB", "SFO STATION", "LA_SFO Warehouse", a hub's
// code before the site's own. The site's code is its airport's.
const SWIFTX_NUMBER = /^SWX\d{18}$/;
const SWIFTX_SITE = /^(?:[A-Z]{2,3}_)?([A-Z]{3}) (?:HUB|STATION|WAREHOUSE)$/i;
// Royal Mail's scan on a parcel to the United Kingdom, in Techlink's words.
const ROYAL_MAIL_SCAN = /^shipment in transit\.?$/i;
// A scan of Freightways' couriers in New Zealand, which names the courier and their depot after the area, without a space:
// "Pickup, Picked up in area Airportby Courier 1.Couriers home branch is Example".
const FREIGHTWAYS_SCAN = /^(?:Pickup, |Delivery, )?(.{1,20}\bin area \S.{0,120}?) ?by Courier \w{1,8}\. ?Couriers home branch is .+$/i;
/** The flight's landing, "Arrive at the destination airport", which Techlink records itself. */
const AIRPORT_ARRIVAL = 'InTransit_Arrival';
const AIRPORT_DEPARTURE = 'InTransit_Departure';
// No flight from China reaches North America sooner; the fastest take eight hours.
const SHORTEST_FLIGHT_MS = 6 * 3_600_000;
const NORTH_AMERICA = ['US', 'CA'];
const MAX_ENTRIES = 50;
const MAX_SCANS = 200;
const countries = new Intl.DisplayNames(['en'], { type: 'region' });

/** A Techlink waybill, in capitals; anything else is not one Techlink issues. */
export function normalizeTechlinkNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Techlink waybills are ZHPHD, twelve digits starting with a date, and ML');
  return number;
}

/** An optional text field; anything but a string or null is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Techlink returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A scan's clock as an ISO wall time, to the second; the day and time must exist. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const date = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!date || Number(match![4]) > 23 || Number(match![5]) > 59 || Number(match![6]) > 59) {
    throw new SchemaError(PROVIDER, 'Techlink returned an invalid scan time');
  }
  return `${date}T${match![4]}:${match![5]}:${match![6]}`;
}

/** A country code as its English name, nothing for SwiftX's "Delivery Location", which names no place; anything else as given. */
function place(location: string): string {
  if (SWIFTX_DOOR.test(location)) return '';
  return COUNTRY.test(location) ? countries.of(location) ?? location : location;
}

/** The clock of a SwiftX site in the United States, from the airport code it goes by; null for any other place. */
function swiftxSiteZone(location: string): string | null {
  const code = SWIFTX_SITE.exec(location)?.[1];
  const zone = code ? airportTimeZone(code.toUpperCase()) : null;
  return zone && keepsZone('US', zone) ? zone : null;
}

/**
 * One scan. Techlink's own records are on Beijing's clock: the order's
 * electronic information, which has no place, and the scans at its warehouse
 * in China. So are a scan abroad that names its centre in brackets and the
 * flight's landing at the destination airport: on the destination's clock,
 * such scans came hours after a lookup that returned them, and no flight to
 * the United States would land within twenty hours of the departure Techlink
 * dates in China. `withFlownLandings` reads the few landings written on the
 * destination's clock.
 * J&T Express Australia's scans of a parcel bound for Australia are on
 * Sydney's clock, whatever state the depot is in: J&T's own instants for them
 * are those wall clocks at Sydney's offset, where a Queensland depot keeps an
 * hour less in summer. A history whose scans read only as other carriers' do
 * too ("Your parcel has been delivered.") is not J&T's (`jAndTAu` false).
 * SwiftX's scans at its own sites in the United States are on the site's clock, as on SwiftX's
 * tracker, which states each site's offset: read on one clock, its scans at Pacific sites reached
 * Techlink's tracker three hours later than those at Atlantic sites. The scans in New Zealand of an
 * import Freightways Global clears are its page's, landing included, on New Zealand's clock. Royal
 * Mail's scans in the United Kingdom, all "Shipment in Transit", are an hour behind UTC: each has the
 * second of one of Royal Mail's own, an hour later. A scan anywhere else keeps its wall clock.
 */
function scan(row: unknown, number: string, jAndTAu: boolean): CarrierEvent {
  if (!isRecord(row) || typeof row.order_num !== 'string') throw new SchemaError(PROVIDER, 'Techlink returned an invalid scan');
  // Every scan names the shipment it belongs to.
  if (normalizeTrackingNumber(row.order_num) !== number) throw new IndeterminateError(PROVIDER, 'Techlink answered for another shipment');
  const code = text(row, 'track_sub_code', 64) || text(row, 'track_code', 64);
  if (code && !CODE.test(code)) throw new SchemaError(PROVIDER, 'Techlink returned an invalid scan code');
  const words = text(row, 'description', 1000) || text(row, 'track_name', 1000);
  const description = FREIGHTWAYS_SCAN.exec(words)?.[1] ?? words;
  if (!description) throw new SchemaError(PROVIDER, 'Techlink returned a scan without its wording');
  const local = wallClock(text(row, 'actual_time', 40) || text(row, 'create_date', 40));
  const location = text(row, 'location', 120);
  const lastMile = normalizeTrackingNumber(text(row, 'lm_track_num', 200));
  const freightways = location === 'NZ' && isFreightwaysGlobalLabel(lastMile) ? isoTime(local, AUCKLAND)?.iso : null;
  const own = !freightways && (location === 'CN' || (!location && text(row, 'track_code', 64) === 'InfoReceived') || BRACKETED.test(description)
    || code === AIRPORT_ARRIVAL);
  const time = own ? isoTime(local, BEIJING)?.iso : null;
  const sydney = !own && jAndTAu && text(row, 'receive_country', 8) === 'AU' && jAndTAuRelayedStage(description) ? isoTime(local, SYDNEY)?.iso : null;
  const site = !own && text(row, 'receive_country', 8) === 'US' && SWIFTX_NUMBER.test(lastMile)
    ? swiftxSiteZone(location) : null;
  const sited = site ? isoTime(local, site)?.iso : null;
  const royalMail = location === 'GB' && ROYAL_MAIL_SCAN.test(description) ? DateTime.fromISO(`${local}-01:00`).setZone(LONDON) : null;
  const staged = techlinkStage(code, description);
  const shown = place(location);
  return {
    ...(royalMail ? { local_time: royalMail.toFormat("yyyy-MM-dd'T'HH:mm:ss"), time: royalMail.toISO({ suppressMilliseconds: true })!, time_zone: LONDON, time_zone_basis: 'carrier' }
      : time ? { time } : freightways ? { local_time: local, time: freightways, time_zone: AUCKLAND, time_zone_basis: 'carrier' } : sydney ? { local_time: local, time: sydney, time_zone: SYDNEY, time_zone_basis: 'carrier' }
      : sited ? { local_time: local, time: sited, time_zone: site!, time_zone_basis: 'place' } : { local_time: local }),
    description,
    ...(shown ? { location: shown } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
}

/**
 * The scans with a landing in the United States or Canada that Beijing's clock puts within hours of the departure from
 * China, sooner than any flight gets there, left on its wall clock, the destination's: JiaYou, which carries such a
 * parcel, lists the landing at the same digits on Toronto's clock.
 */
function withFlownLandings(events: CarrierEvent[], destination: string): CarrierEvent[] {
  const departed = Math.max(...events.map((event) => event.provider_code === AIRPORT_DEPARTURE && event.time ? Date.parse(event.time) : -Infinity));
  if (!NORTH_AMERICA.includes(destination)) return events;
  return events.map((event) => {
    if (event.provider_code !== AIRPORT_ARRIVAL || !event.time || event.time_zone || Date.parse(event.time) - departed >= SHORTEST_FLIGHT_MS) return event;
    const { time, ...landing } = event;
    return { ...landing, local_time: time.slice(0, 19) };
  });
}

/**
 * The reply of `POST /api/trackinfo/` for one number:
 * `{"data":[{order_num, track_list, new_track, msg}],"msg":"success","code":200}`,
 * one entry per number asked, its scans newest first in `track_list` and the
 * newest again in `new_track`. An order the tracker does not have has no scans
 * and the entry's `msg` says so; an order it has before its first scan has
 * none and `success`. Every scan must name the whole number asked.
 */
export function parseTechlink(payload: unknown, raw: string): CarrierResult {
  const number = normalizeTechlinkNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'Techlink returned an invalid envelope');
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, 'Techlink did not complete the lookup');
  if (!Array.isArray(payload.data) || payload.data.length > MAX_ENTRIES) throw new SchemaError(PROVIDER, 'Techlink returned an invalid result');
  const mine = payload.data.filter((entry) => isRecord(entry) && typeof entry.order_num === 'string'
    && normalizeTrackingNumber(entry.order_num) === number) as Record<string, unknown>[];
  if (!mine.length) throw new IndeterminateError(PROVIDER, 'Techlink answered for another number');
  if (mine.length > 1) throw new IndeterminateError(PROVIDER, 'Techlink returned several results for the number');
  const entry = mine[0]!;
  if (!Array.isArray(entry.track_list) || entry.track_list.length > MAX_SCANS) {
    throw new SchemaError(PROVIDER, 'Techlink returned a shipment with invalid scans');
  }
  const message = text(entry, 'msg', 200);
  if (!entry.track_list.length) {
    if (message === NO_ORDER) throw new NotFoundError(PROVIDER);
    if (message === 'success') throw new NoHistoryError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'Techlink returned an unexpected answer');
  }

  const rows = entry.track_list as Record<string, unknown>[];
  const jAndTAu = relaysJAndTAu(rows.map((row) => isRecord(row) ? text(row, 'description', 1000) || text(row, 'track_name', 1000) : ''));
  const read = withFlownLandings(rows.map((row) => scan(row, number, jAndTAu)), text(rows[0]!, 'receive_country', 8));
  // Newest first, as the tracker lists them; an oldest-first reply is turned round.
  const wall = (index: number) => text(rows[index]!, 'actual_time', 40) || text(rows[index]!, 'create_date', 40);
  const events = wall(0) < wall(rows.length - 1) ? read.reverse() : read;
  const destination = text(rows[0]!, 'receive_country', 8);
  const partners = new Set(rows.map((row) => normalizeTrackingNumber(text(row, 'lm_track_num', 200))).filter((partner) => partner && partner !== number));
  const [partner] = partners;
  const newest = events[0]!;
  const scanned = events.find((event) => event.stage);
  const stage = scanned?.stage as Stage | undefined;
  const leftAt = stage === 'delivered' ? hualeiLeftAt(scanned!.description) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: scanned!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time }),
    expected_delivery: null,
    ...(COUNTRY.test(destination) ? { destination_country: destination } : {}),
    // The delivering carrier's number, when the scans carry one; the reply does not name the carrier. An import into
    // New Zealand under a courier's label there is Freightways Global's, whose page holds it before and after that courier does.
    ...(partners.size === 1 && PARTNER_NUMBER.test(partner!) ? { delivery_tracking_number: partner!,
      ...(destination === 'NZ' && isFreightwaysGlobalLabel(partner!) ? { delivery_carrier: 'freightways-global' as const } : {}) } : {}),
    ...(leftAt ? { delivery_note: leftAt } : {}),
    events,
  };
}
