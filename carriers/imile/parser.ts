import { DateTime } from 'luxon';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { courierFields, sinceLastMove, type NamedCourier } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { placesForEvents } from '../../places/index.js';
import { mainZone } from '../../places/zones.js';
import { imileCountryClock } from './clock.js';
import { IMILE_SUPPORT, imilePutOff, imileReturnStart, imileStage, imileVendor } from './status.js';
import { assignedDriver, DESK_RECEIVER, IMILE_AT_STATION, driverContact, imileDisplayWording, PLACE_RECEIVER, withoutContacts, withoutOperator } from './wording.js';

export const PROVIDER = 'iMile';
// A long history is a few kilobytes.
export const IMILE_MAX_BYTES = 512 * 1024;
// Letters and digits with at least one digit: iMile's own waybills and the partners' references its tracker also answers.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,40}$/;
// iMile's own waybill, which its tracker can answer a partner's reference with: thirteen digits, or fourteen, as those
// from 49 and the Brazilian ones it answers a `KW` reference with.
const WAYBILL = /^\d{13,14}$/;
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const CODE = /^\d{1,6}$/;
// How a service words a refusal to answer more requests.
const THROTTLED = /too many|too frequent|frequently|rate limit|请求(?:过于)?频繁|访问(?:过于)?频繁/i;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/**
 * iMile's country codes, from its own country list: mostly ISO's three
 * letters, but `KSA`, `UAE`, `RSA` and `BIH` (Bahrain) are its own. The page
 * also names `USA`.
 */
const COUNTRIES: Readonly<Record<string, string>> = {
  AUS: 'AU', AUT: 'AT', BIH: 'BH', BRA: 'BR', CHN: 'CN', COL: 'CO', DOM: 'DO', SLV: 'SV', DEU: 'DE', GTM: 'GT',
  HND: 'HN', HUN: 'HU', ITA: 'IT', KWT: 'KW', LBN: 'LB', MEX: 'MX', NZL: 'NZ', MKD: 'MK', OMN: 'OM', PER: 'PE',
  POL: 'PL', QAT: 'QA', KSA: 'SA', SRB: 'RS', SVK: 'SK', RSA: 'ZA', ESP: 'ES', TUR: 'TR', UAE: 'AE', GBR: 'GB', USA: 'US',
};

/** A number for iMile's tracker, in upper case; anything else is not one it answers. */
export function normalizeImileNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'iMile numbers are letters and digits');
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `iMile returned an invalid ${key}`);
  return clean(value, maxLength);
}

// The proof-of-delivery link some countries' delivery scans carry, the only markup the page
// reads in a wording: it shows the rest as text, angle brackets included.
const PROOF = /<div[^>]*\bviewPic\b[^>]*>[\s\S]*?<\/div>/gi;
// Who took the parcel, in 【】: "received by 【Self】", ", Receiver Type:【Self】".
const RECEIVER = /\s*[,，;；]?\s*(?:\bby|\bReceiver Type\s*[:：]?)\s*【([^】]*)】/gi;

function tidy(text: string): string {
  return clean(text.replace(/\s+([,，;；.。])/g, '$1')).replace(/^[\s,，;；]+|[\s,，;；]+$/g, '');
}

/**
 * The driver of the parcel's round, unless it has moved on since: the phone the round's scan gives, or else the driver
 * its station named right before it. A second round after that one can be another driver's.
 */
function roundDriver(newestFirst: readonly CarrierEvent[]): NamedCourier | undefined {
  const leg = sinceLastMove(newestFirst);
  const rounds = leg.filter((event) => event.stage === 'out_for_delivery');
  const phone = rounds.map((event) => driverContact(event.description ?? '')?.phone).find(Boolean);
  if (phone) return { phone };
  return rounds.length === 1 ? assignedDriver(newestFirst[leg.length]?.description ?? '') : undefined;
}

/** A receiver type that names where the courier left the parcel, such as a mail box. */
function placeReceiver(clause: string, receiver: string): boolean {
  return /^[\s,，;；]*Receiver Type/i.test(clause) && PLACE_RECEIVER.test(receiver.trim());
}

/**
 * A scan's wording without the proof-of-delivery link, the support footer and
 * the hub operator's name. Who took the parcel and the driver's phone stay, and
 * so do the centre names in 【】 for the stage rules to read past.
 */
export function imileWording(raw: string): string {
  return tidy(withoutOperator(raw)
    .replace(PROOF, ' ')
    .replace(IMILE_SUPPORT, '')
    .replace(/(?<=\S)(?=You can contact\b)/i, ' '));
}

/** The wording a scan is staged by: without a phone or who took the parcel, unless the receiver type names a place. */
function stagingWording(wording: string): string {
  return tidy(withoutContacts(wording).replace(RECEIVER, (clause: string, receiver: string) => placeReceiver(clause, receiver) ? clause : ''));
}

/** Who took the parcel, as a scan names them in 【】: "Self", "Family", "Reception" or a name. A mail box or a locker is not one. */
export function imileReceiver(wording: string): string {
  for (const match of wording.matchAll(RECEIVER)) {
    const receiver = match[1]!.trim();
    if (DESK_RECEIVER.test(receiver) || !PLACE_RECEIVER.test(receiver)) return clean(match[1], 120);
  }
  return '';
}

/** Where the courier left the parcel, as the receiver type of its delivery names it: a mail box or a locker. */
function leftPlace(wording: string): string {
  const [clause = '', receiver = ''] = [...wording.matchAll(RECEIVER)].find(([, name]) => !DESK_RECEIVER.test(name!.trim())) ?? [];
  return placeReceiver(clause, receiver) ? clean(receiver, 60) : '';
}

/**
 * A scan's clock: a wall clock to the second with no zone. The page says it
 * is the recipient country's time, which places it once that country is known.
 */
function scanClock(row: Record<string, unknown>): string {
  const stamp = text(row, 'time', 32);
  const local = stamp.replace(' ', 'T');
  // Parsing in UTC checks the calendar digits only; the wall clock keeps no offset.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!WALL_CLOCK.test(stamp) || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'iMile returned an invalid scan time');
  }
  return local;
}

/** A scan's `trackStage`, a number or none; anything else is a changed reply. */
function stageCode(row: Record<string, unknown>): string {
  const value = row.trackStage;
  if (value === null || value === undefined) return '';
  const code = typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value)
    : typeof value === 'string' && CODE.test(value.trim()) ? value.trim() : null;
  if (code === null) throw new SchemaError(PROVIDER, 'iMile returned an invalid scan stage');
  return code;
}

function projectRow(row: Record<string, unknown>): { key: string; event: CarrierEvent; receiver: string; left: string; returnStart: boolean } | null {
  const code = stageCode(row);
  const written = imileWording(text(row, 'content', 2_000)) || text(row, 'trackStageTx', 120);
  if (!written) throw new SchemaError(PROVIDER, 'iMile returned a scan without wording');
  const local = scanClock(row);
  const location = text(row, 'operateStationName', 120);
  const staged = imileStage(code, stagingWording(written));
  const description = imileDisplayWording(written, location);
  // A row that only books a flight is still to come: no scan.
  if (!description) return null;
  const event: CarrierEvent = {
    local_time: local,
    // A delivery's station is the depot the courier set out from, not where the parcel was left.
    ...(location && staged?.stage !== 'delivered' ? { location } : {}),
    description,
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { key: JSON.stringify([local, code, tidy(withoutContacts(description)), location]), event, receiver: staged?.stage === 'delivered' ? imileReceiver(written) : '',
    left: staged?.stage === 'delivered' ? leftPlace(written) : '',
    returnStart: imileReturnStart(code, stagingWording(written)) };
}

/** iMile's receipt at a centre (Inbound), the first scan in its hands when nothing before it moved the parcel. */
export const RECEIPT = '2004';
const UNMOVED: ReadonlySet<string> = new Set(['registered', 'pending']);
/** Whether a scan moved the parcel: a stage past the order record that a map or rule gave it. */
export const imileMoved = (event: CarrierEvent): boolean => Boolean(event.stage && !UNMOVED.has(event.stage) && event.stage_source !== 'none');

/**
 * Reads iMile's receipt at a centre as the acceptance when only the order record comes before
 * it, a history newest first: the parcel reached iMile from a sender or carrier it does not show.
 */
function readFirstReceipt(events: readonly CarrierEvent[]): void {
  const first = [...events].reverse().find(imileMoved);
  if (first?.provider_code === RECEIPT && first.stage === 'in_transit') first.stage = 'accepted';
}

// The end of an attempt: "Delivery attempt finished,return to Local logistics company warehouse.", or "failure".
const ATTEMPT_END = /^delivery attempt (?:finished|failure)\b/i;

/**
 * Reads the end of an attempt after the driver's reason for it, a history newest first, as the
 * same attempt: it keeps the failed attempt's stage rather than count as another. After a round put
 * off before it reached the parcel nothing was attempted, and it is the parcel back at the station.
 */
function readAttemptEnds(events: readonly CarrierEvent[]): void {
  let previous: CarrierEvent | undefined;
  for (const event of [...events].reverse()) {
    if (ATTEMPT_END.test(event.description ?? '') && event.stage === 'failed_attempt' && previous?.stage === 'failed_attempt') {
      event.stage_source = 'none';
    } else if (ATTEMPT_END.test(event.description ?? '') && imilePutOff(previous?.description ?? '')) {
      event.stage = 'in_transit';
      event.description = IMILE_AT_STATION;
    }
    if (event.stage) previous = event;
  }
}

// Scans that take the parcel out to the recipient again, which end a return.
const DELIVERY_RUN: ReadonlySet<string> = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);

/**
 * Puts the scans from a return's start on the way back to the sender, a history newest first.
 * iMile may move the parcel back under its ordinary codes, receipts and departures from its
 * centres: they read as the problem the return is, as Return Handling Process (`1008`) does,
 * until a delivery run takes it out to the recipient again. The run that ends with the sender
 * having it back is the return's own.
 */
function markReturnLeg(events: CarrierEvent[], starts: ReadonlySet<CarrierEvent>): void {
  const toSender = new Set<CarrierEvent>();
  let sentBack = false;
  for (const event of events) {
    if (event.stage === 'returned') sentBack = true;
    else if (starts.has(event)) sentBack = false;
    else if (sentBack) toSender.add(event);
  }
  let returning = false;
  for (const event of [...events].reverse()) {
    const run = event.stage !== undefined && DELIVERY_RUN.has(event.stage);
    if (starts.has(event)) returning = true;
    else if (run && !toSender.has(event)) returning = false;
    if (!returning) continue;
    event.provider_leg = 'return';
    if (event.stage === 'in_transit' || event.stage === 'accepted' || (run && !starts.has(event) && event.stage !== 'delivered')) event.stage = 'exception';
  }
}

/**
 * The carrier iMile handed the parcel to for the last mile, as its hand-over scan names it, with the number asked when
 * it is one of that carrier's own: a Brazilian parcel's partner reference is iMile's and Anjun Express's alike. Without
 * such a scan, the last-mile number (`onward`) names its carrier when its shape is that carrier's alone.
 */
function lastMile(events: readonly CarrierEvent[], number: string, onward: string): { delivery_carrier?: string; delivery_tracking_number?: string } {
  const vendor = events.map(({ description }) => imileVendor(description ?? '')).find(Boolean);
  const carrier = vendor ? carrierIdFromPartner(vendor) : null;
  if (carrier && carrier !== 'imile') {
    return { delivery_carrier: carrier,
      ...((detectCarrierMatch(number).candidates as string[]).includes(carrier) ? { delivery_tracking_number: number } : {}) };
  }
  const match = vendor || !onward ? null : detectCarrierMatch(onward);
  return match?.confidence === 'high' && match.carrier !== 'unknown' && match.carrier !== 'imile'
    ? { delivery_carrier: match.carrier, delivery_tracking_number: onward } : {};
}

/**
 * The reply of the tracking page's `/saastms/mobileWeb/track/query` for one
 * number. It answers HTTP 200 with `status` and `resultObject`; the page
 * reports a `success` without a `resultObject` as no data, which is not
 * found. A shipment must name the number asked.
 */
export function parseImile(payload: unknown, raw: string): CarrierResult {
  const number = normalizeImileNumber(raw);
  if (!isRecord(payload) || typeof payload.status !== 'string') throw new SchemaError(PROVIDER, 'iMile returned an invalid envelope');
  if (payload.status !== 'success') {
    if (THROTTLED.test(clean(payload.message, 300))) throw new RateLimitedError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'iMile did not complete the lookup');
  }
  const shipment = payload.resultObject;
  if (shipment === null || shipment === undefined) throw new NotFoundError(PROVIDER);
  if (!isRecord(shipment) || typeof shipment.waybillNo !== 'string') throw new SchemaError(PROVIDER, 'iMile returned a shipment without its number');
  const answered = clean(shipment.waybillNo, 64).toUpperCase();
  // A partner's reference iMile answers with its own waybill: iMile matches the whole reference, as one a digit off gets
  // no shipment, and its waybill becomes the canonical number. A waybill asked must come back itself.
  const resolved = answered !== number && !WAYBILL.test(number) && WAYBILL.test(answered);
  if (answered !== number && !resolved) throw new IndeterminateError(PROVIDER, 'iMile answered for another shipment');
  const rows = shipment.trackInfos ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'iMile returned a shipment with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'iMile returned an oversized history');

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const receivers = new Map<CarrierEvent, string>();
  const places = new Map<CarrierEvent, string>();
  const returnStarts = new Set<CarrierEvent>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'iMile returned an invalid scan');
    const scan = projectRow(row);
    if (!scan || seen.has(scan.key)) continue;
    seen.add(scan.key);
    events.push(scan.event);
    if (scan.receiver) receivers.set(scan.event, scan.receiver);
    if (scan.left) places.set(scan.event, scan.left);
    if (scan.returnStart) returnStarts.add(scan.event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);
  // Newest first, as the page lists them; an oldest-first reply is turned round.
  const newestFirst = (events[0]!.local_time as string) < (events.at(-1)!.local_time as string) ? events.reverse() : events;
  markReturnLeg(newestFirst, returnStarts);
  readFirstReceipt(newestFirst);
  readAttemptEnds(newestFirst);

  const code = text(shipment, 'country', 8).toUpperCase();
  const country = Object.hasOwn(COUNTRIES, code) ? COUNTRIES[code] : undefined;
  // Every scan shows the recipient country's clock: a country of one zone
  // places them all, and one of several leaves them local but for the scans
  // away from it.
  const zone = country ? imileCountryClock(country) : null;
  const placed = zone ? newestFirst.map(({ local_time, ...event }): CarrierEvent => {
    const time = isoTime(local_time, zone)?.iso;
    return time ? { time, ...event } : { local_time, ...event };
  }) : country ? awayOnCountryClock(newestFirst, country) : newestFirst;
  const summary = imileSummary(placed);
  const delivered = summary.current_stage === 'delivered'
    ? newestFirst.find((event) => event.stage === 'delivered' && event.stage_source !== 'none') : undefined;
  const signedBy = delivered ? receivers.get(delivered) ?? '' : '';
  const left = delivered ? places.get(delivered) ?? '' : '';
  return {
    ...summary,
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(left ? { delivery_note: left } : {}),
    ...courierFields([roundDriver(newestFirst)]),
    ...(resolved ? { canonical_tracking_number: answered } : {}),
    ...lastMile(newestFirst, number, normalizeTrackingNumber(text(shipment, 'lmWaybillNo', 64)).toUpperCase()),
    expected_delivery: summary.current_stage === 'delivered' || summary.current_stage === 'returned' ? null : scheduledDay(placed),
    ...(country ? { destination_country: country } : {}),
    events: placed.slice(0, MAX_EVENTS),
    ...(newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

/**
 * A history in a country of several zones, which the reply does not tell apart, with the scans away
 * from that country on its main clock once a scan is placed in another: those placed abroad, and
 * those placed nowhere before the parcel reached the country, such as the order record and the
 * take-off. They are still on the recipient country's clock, never the clock where they happened:
 * read on Shenzhen's, a Mexican parcel's dispatch there would come fourteen hours early. They say
 * how their zone was chosen; the scans in the country keep their wall clocks alone.
 */
function awayOnCountryClock(newestFirst: readonly CarrierEvent[], country: string): CarrierEvent[] {
  const zone = mainZone(country);
  if (!zone) return [...newestFirst];
  const oldestFirst = [...newestFirst].reverse();
  const places = placesForEvents(oldestFirst.map(({ location }) => typeof location === 'string' ? location : null),
    { destinationCountry: country, carriers: ['imile'] });
  const abroad = places.map((place) => Boolean(place && place.country !== country));
  if (!abroad.includes(true)) return [...newestFirst];
  // Where the parcel reached the country, or with no scan placed there, past the last scan placed abroad.
  const reached = places.findIndex((place) => place?.country === country);
  const arrival = reached >= 0 ? reached : abroad.lastIndexOf(true) + 1;
  const away = new Set(oldestFirst.filter((_, at) => abroad[at] || (!places[at] && at < arrival)));
  return newestFirst.map((event) => {
    const time = away.has(event) && typeof event.local_time === 'string' ? isoTime(event.local_time, zone)?.iso : undefined;
    return time ? { ...event, time, time_zone: zone, time_zone_basis: 'destination' } : event;
  });
}

// The delivery day iMile books, "Shipment is scheduled to [2026-05-20].", after any centre heading the sentence.
const SCHEDULED = /^(?:[^:]{1,120}: )?(?:shipment is )?scheduled to \[(\d{4})-(\d{2})-(\d{2})\]/i;
// Scans after which a booked day no longer stands: an attempt that failed, a problem, the pickup point, the end.
const SPENT: ReadonlySet<string> = new Set(['failed_attempt', 'exception', 'ready_for_pickup', 'delivered', 'returned']);

/**
 * The day the newest booking names, while no failed attempt, problem or end has come since and
 * the day is not before the newest scan's. A history newest first, its clocks the recipient's.
 */
function scheduledDay(events: readonly CarrierEvent[]): string | null {
  const clock = (event: CarrierEvent) => String(event.time ?? event.local_time ?? '').slice(0, 10);
  for (const event of events) {
    if (event.stage && SPENT.has(event.stage)) return null;
    const match = SCHEDULED.exec(event.description ?? '');
    if (!match) continue;
    const day = calendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
    return day && day >= clock(events[0]!) ? day : null;
  }
  return null;
}

/** The status a history newest first gives: its newest staged scan's stage, and its newest scan's wording and clock. */
export function imileSummary(events: readonly CarrierEvent[]): CarrierResult {
  const newest = events[0]!;
  // A pending scan or a notice, which keeps the stage before it as Cainiao's do, moves nothing.
  const current = events.find((event) => event.stage && event.stage !== 'pending' && event.stage_source !== 'none');
  const stage = current?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time }),
  };
}
