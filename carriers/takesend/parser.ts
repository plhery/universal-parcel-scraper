import { load, type Cheerio } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { plannedEvent, plannedEvents } from '../../core/result/planned.js';
import { languageStageStatus } from '../../core/status/index.js';
import { countryCode, countryTimeZone, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { airportTimeZone, locatePlace } from '../../places/index.js';
import { chinaClock } from '../china-post/parser.js';
import { isGofoFranceRow } from '../gzyl/europe-rows.js';
import { isPosteOrderNotice, posteOrderNoticeTime } from '../poste-italiane/relay.js';
import { hualeiLeftAt } from '../gzyl/usps-rows.js';
import { chinaPostCountry, chinaPostDestinationRows, chinaPostLabelPlace } from '../china-post/status.js';
import { takesendStage, takesendStatusStage } from './status.js';

export const PROVIDER = 'Take Send';
// One parcel's reply is about a kilobyte.
export const TAKESEND_MAX_BYTES = 256 * 1024;
const NUMBER = /^TS\d{13}$/;
const CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
// Take Send writes its own name in the place column of its own scans; it is no place.
// Neither are its placeholders and its word for the line's agent.
const NO_PLACE = /^(?:take ?send(?: logistics)?|null|-|linehaul agent)$/i;
// A scan of the carrier that delivers, UPS, copied at that carrier's digits with its place behind the words and none in the
// place column: "Arrived at Facility[Example Town, Germany]".
const PLACE_BEHIND = /^([^[\]]+?)\s*\[([^[\]]{2,80})\]$/;
// The rows another line's tracker words, from its data to the hand-over abroad, which Take Send copies on UTC: the
// record of the data came eight hours to the second before Take Send's own row of it, and the delivering carrier's
// acceptance at the digits its own tracker's +01:00 gives in UTC. GOFO France's scans, which it copies in GOFO's English at
// their towns (`isGofoFranceRow`), are on UTC as well: GOFO's own tracker gives each of them an hour later on Paris time.
const RELAYED_ON_UTC = /^(?:parcel data received|registered parcel data, parcel not dispatched yet|parcel (?:received|processed|departure) (?:at|in) .{1,40} sorting centre\.?|customs declaration completed|custom clearance completed|parcel (?:departure in transit facility|is leaving airport|arrives at airport)\b.{0,40}|your shipment has been accepted by delivery carrier)$/i;

/** A Take Send number: TS and thirteen digits, in capitals. */
export function normalizeTakesendNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Take Send numbers are TS and thirteen digits');
  return number;
}

function attribute(node: Cheerio<Element>, name: string, max = 300): string {
  const value = node.attr(name) ?? '';
  if (value.length > max) throw new SchemaError(PROVIDER, 'Take Send returned an invalid tracking field');
  return clean(value, max);
}

function clock(value: string): string {
  if (CLOCK.test(value)) {
    const local = value.replace(' ', 'T');
    if (DateTime.fromISO(local, { zone: 'UTC' }).isValid) return local;
  }
  throw new SchemaError(PROVIDER, 'Take Send returned an invalid scan clock');
}

/**
 * The partner's number the record names, in `transbillid` or `billid`, when that partner's own
 * rules claim it whole at high confidence: on the line to the United States, YWE's.
 */
function handoff(track: Cheerio<Element>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  for (const name of ['transbillid', 'billid']) {
    const reference = normalizeTrackingNumber(attribute(track, name, 64)).toUpperCase();
    if (!/^[A-Z0-9]{6,40}$/.test(reference) || reference === number) continue;
    const match = detectCarrierMatch(reference);
    if (match.confidence === 'high' && match.carrier !== 'unknown' && match.carrier !== 'takesend') {
      return { delivery_carrier: match.carrier, delivery_tracking_number: reference };
    }
  }
  return {};
}

/**
 * A scan's clock. Take Send's scans in China are on Beijing's wall clock. Its scans placed at
 * another country's code, from the flight's last stop to the destination's customs, carry that
 * place's wall clock: read on Beijing's, a parcel landed in the United States four hours after
 * its last stop in Hong Kong. So do the airline's scans it places at an airport's code ("AMS"),
 * which the airport's zone dates, and the delivering carrier's scans at a town abroad, named in
 * that carrier's style ("Newark, NJ 07100 NJ 07100", "New York NY USA", "gb,example do"):
 * read on Beijing's, an arrival at a facility in Virginia came thirteen hours before a copy of the
 * same scan stating -05:00 at the same digits. A country with one clock dates them; another keeps
 * the wall clock alone, for the facade to date by its place. `home` is the country the parcel is in after its landing: a
 * town no map places by its name alone is looked for there.
 */
function scanClock(local: string, place: string, home: string | null = null): Pick<CarrierEvent, 'local_time' | 'time' | 'time_zone' | 'time_zone_basis'> {
  const airport = airportAt(place);
  if (!abroad(place, home)) return chinaClock(local);
  const zone = airport ?? countryTimeZone(placeCountry(place, home)!);
  const time = zone ? isoTime(local, zone) : null;
  return time ? { local_time: local, time: time.iso, time_zone: zone!, time_zone_basis: 'place' } : { local_time: local };
}

/**
 * The clock of a scan the destination's post made, which China Post copies in Chinese at that post's digits
 * (`chinaPostDestinationRows`): read on Beijing's, Spain's arrival came seven hours before China Post's own copy of it.
 * The country the scan names in 【】 dates it, else the record's. China Post writes the United States' on Beijing's clock.
 */
function destinationPostClock(local: string, wording: string, destination: string | null): ReturnType<typeof scanClock> {
  const named = chinaPostCountry(chinaPostLabelPlace(wording) ?? '');
  const country = named ?? destination;
  if (country === 'US') return chinaClock(local);
  const zone = country ? countryTimeZone(country) : null;
  const time = zone ? isoTime(local, zone) : null;
  return time ? { local_time: local, time: time.iso, time_zone: zone!, time_zone_basis: named ? 'place' : 'destination' } : { local_time: local };
}

const airportAt = (place: string): string | null => (/^[A-Z]{3}$/.test(place) ? airportTimeZone(place) : null);

/** Whether a scan's place is out of mainland China: an airport's code, or a place in another country. */
const abroad = (place: string, home: string | null = null): boolean => airportAt(place) !== null || ![null, 'CN'].includes(placeCountry(place, home));

/** The country a scan's place names: as a country, by the code before a comma ("gb,…"), or as a town, a small one in `home` alone. */
function placeCountry(place: string, home: string | null = null): string | null {
  if (!place) return null;
  return countryCode(place) ?? countryCode(/^([a-z]{2}),/i.exec(place)?.[1]) ?? locatePlace(place)?.country
    ?? (home && !NO_PLACE.test(place) ? locatePlace(place, { countries: [home] })?.country : null) ?? null;
}

/** A scan's words and its place: the place column's, or the one behind the words where they name one a map knows. */
function wordsAndPlace(item: Cheerio<Element>): { description: string; place: string } {
  const words = attribute(item, 'intro') || attribute(item, 'statusnameus') || attribute(item, 'statusname');
  const place = attribute(item, 'place', 200);
  const [, description, behind] = place && !NO_PLACE.test(place) ? [] : PLACE_BEHIND.exec(words) ?? [];
  return behind && placeCountry(behind) ? { description: description!, place: behind } : { description: words, place };
}

/** The earliest instant a scan's clock can mean: its time, or its wall clock in the zone furthest ahead. */
const earliest = (event: CarrierEvent): number => Date.parse(event.time ?? `${event.local_time}+14:00`);

/**
 * The reply of the Kingtrans K5 tracker's `WebTrack?action=repeat` for one number: one `track`
 * under `xdoc/xout`, bound to the number by `searchBillid`. A record carries `transbillid` and its
 * scans as `trackitem`, newest first; a number the tracker does not know comes back echoed alone.
 * A row dated after the read, such as an airline's arrival listed before it lands, is no scan: it
 * is kept as a planned step and its clock named in `written_ahead`.
 */
export function parseTakesend(xml: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeTakesendNumber(raw);
  const $ = load(xml, { xml: true });
  const tracks = $('xdoc > xout > track');
  if (tracks.length !== 1) throw new SchemaError(PROVIDER, 'Take Send returned no single tracking record');
  const track = tracks.first();
  if (normalizeTrackingNumber(attribute(track, 'searchBillid', 64)).toUpperCase() !== number) {
    throw new SchemaError(PROVIDER, 'Take Send answered for another number');
  }
  const items = track.children('trackitem');
  if (track.attr('transbillid') === undefined) {
    if (items.length) throw new SchemaError(PROVIDER, 'Take Send returned scans without a record');
    throw new NotFoundError(PROVIDER);
  }
  if (items.length > 500) throw new SchemaError(PROVIDER, 'Take Send returned an invalid history');
  const partner = handoff(track, number);
  if (!items.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed',
    deliveryCarrier: partner.delivery_carrier ?? undefined, deliveryTrackingNumber: partner.delivery_tracking_number ?? undefined });
  // The delivering network's scans carry no place, in English, once the parcel is abroad ("Arrived processing center"
  // after the hand-over in Paris): read on Beijing's clock they came seven hours before the same scans with their offset.
  // They keep the wall clock, for the facade to date by the scan before them. A record of the shipment's data placed abroad
  // is not the parcel there.
  const scans = items.toArray().map((element) => ({ ...wordsAndPlace($(element)), local: clock(attribute($(element), 'sdate', 32)) }));
  const landed = scans.filter(({ description, place }) => abroad(place) && takesendStage(description)?.stage !== 'registered')
    .map(({ local }) => local).sort()[0];
  const country = countryCode(attribute(track, 'country', 80));
  const words = scans.map(({ description }) => description);
  const postAbroad = chinaPostDestinationRows(scans.map(({ description, local }) => ({ wording: description, wall: Date.parse(`${local}Z`) })));
  const rows: CarrierEvent[] = scans.map(({ description, place, local }, index) => {
    if (!description) throw new SchemaError(PROVIDER, 'Take Send returned an empty scan');
    const staged = takesendStage(description);
    const deliverer = !place && landed !== undefined && local > landed && !/\p{Script=Han}/u.test(description);
    const notice = country === 'IT' && isPosteOrderNotice(description) ? posteOrderNoticeTime(local) : null;
    const dated = notice ? { local_time: local, ...notice } : !place && postAbroad.has(index) ? destinationPostClock(local, description, country)
      : RELAYED_ON_UTC.test(description) || isGofoFranceRow(description, words) ? { local_time: local, time: `${local}+00:00`, time_zone: 'UTC', time_zone_basis: 'carrier' }
      : deliverer ? { local_time: local } : scanClock(local, place, landed !== undefined && local > landed ? country : null);
    return { ...dated, description,
      ...(place && !NO_PLACE.test(place) ? { location: place } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  });
  const ahead = rows.filter((event) => earliest(event) > readAt);
  const writtenAhead = [...new Set(ahead.map((event) => event.time ?? event.local_time!))];
  const planned = plannedEvents(ahead.map(plannedEvent));
  const events = rows.filter((event) => !ahead.includes(event));
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Take Send lists only rows dated after the read', { reason: 'written_ahead',
    writtenAhead, plannedEvents: planned, deliveryCarrier: partner.delivery_carrier ?? undefined,
    deliveryTrackingNumber: partner.delivery_tracking_number ?? undefined });
  const newest = events[0]!;
  const latest = takesendStage(newest.description!);
  const summary = takesendStatusStage(attribute(track, 'trackstatus', 8));
  const current = latest ?? (summary ? { stage: summary, source: 'carrier_map' as const } : null);
  const delivered = newest.stage === 'delivered';
  // Where the delivering carrier left the parcel, as a scan copied from USPS or GOFO says it.
  const leftAt = delivered ? hualeiLeftAt(newest.description) : '';
  return { status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: newest.description!, last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time }), expected_delivery: null,
    ...(delivered && newest.time ? { delivered_at: newest.time } : {}), ...(leftAt ? { delivery_note: leftAt } : {}),
    ...(country ? { destination_country: country } : {}), ...partner,
    events: events.slice(0, 100), ...(events.length > 100 ? { history_truncated: true } : {}),
    ...(writtenAhead.length ? { written_ahead: writtenAhead } : {}), ...(planned.length ? { planned_events: planned } : {}) };
}
