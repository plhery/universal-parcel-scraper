import { DateTime } from 'luxon';
import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { waitingReason } from '../../core/result/waitingReason.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { countryCode, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { destinationRelay, europeanAbroad, partnerPlace, ROYAL_MAIL_HOME, royalMailLabelsPartners, royalMailPartnerCountry, royalMailPartnerWall, royalMailRelayClock } from './clock.js';
import { isRecord } from '../../core/types.js';
import { isRoyalMailDomesticReference } from '../../core/detection/royalMail.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { furtherAlong } from '../../core/status/progress.js';
import type { Stage } from '../../core/status/index.js';
import { royalMailEventStage, royalMailReturning, royalMailScanStage, royalMailStage, royalMailSummaryStage, statusForStage } from './status.js';

/** Read the response produced by Royal Mail's form and hCaptcha callback. */
const TRACKING_BASE = 'https://www.royalmail.com/track-your-item';
const SUMMARY_API_PREFIX = 'https://api-web.royalmail.com/mailpieces/microsummary/v1/summary/';
const EVENTS_API_PREFIX = 'https://api-web.royalmail.com/mailpieces/v3/';
const MAX_EVENTS_TO_INSPECT = 500;
const MAX_EVENTS_TO_RETURN = 100;
// A parcel hub's or a mail centre's receipt, without an acceptance before it.
const FIRST_RECEIPTS = new Set(['EVBAH', 'EVDAC', 'EVDAV']);
// How far apart the two tellings of one arrival from abroad can be.
const TOLD_TWICE_MS = 60_000;
// Stages a scan reaches only once the item has moved.
const MOVED = new Set<string>(['in_transit', 'customs', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup']);
// A Customer Service Point's collection, which can be the recipient's or the delivery office's.
const COLLECTIONS = new Set(['EVNSC', 'EVNCE', 'EVNCO']);
// The delivery office's hand-over to the Post Office branch that keeps the item for its recipient.
const TO_BRANCH: ReadonlySet<string> = new Set(['EVKLC', 'EVKLS']);
// The item kept for its recipient: at a Post Office branch or a locker, or at a parcel shop, whose collection is the
// delivery, and at the delivery office's Customer Service Point, from which it can also go out again.
const AT_COLLECTION_POINT = new Set(['EVPLA', 'LOCFP', 'PSPLA']);
const AT_DELIVERY_OFFICE = new Set(['EVNDA', 'EVNAE']);
/** A Parcelforce parcel: PB, its consignment number and the parcel's place in it. */
const PARCELFORCE_PARCEL = /^PB[A-Z]{2}\d{10}$/;

export function normalizeRoyalMailNumber(raw: string): string {
  const value = raw.toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  // Mail arriving from abroad keeps the sending post's S10 number on Royal Mail's tracker.
  if (!/^[A-Z]{2}\d{9}GB$/.test(value) && !isValidS10TrackingNumber(value) && !isRoyalMailDomesticReference(value)
    && !PARCELFORCE_PARCEL.test(value)) {
    throw new InvalidInputError('Royal Mail', 'Royal Mail tracking numbers must match the UPU S10 format, a domestic 2D reference or a Parcelforce parcel number');
  }
  return value;
}

export function royalMailTrackingUrl(trackingNumber: string): string {
  return `${TRACKING_BASE}#/tracking-results/${normalizeRoyalMailNumber(trackingNumber)}`;
}

export function royalMailSummaryApiUrl(trackingNumber: string): string {
  return `${SUMMARY_API_PREFIX}${normalizeRoyalMailNumber(trackingNumber)}`;
}

export function royalMailEventsApiUrl(trackingNumber: string): string {
  return `${EVENTS_API_PREFIX}${normalizeRoyalMailNumber(trackingNumber)}/events`;
}

/** Preserve offset-free wall time instead of assigning a zone to overseas scans. */
function eventTime(value: unknown): string | null {
  const raw = cleanScalar(value, 64);
  // A date or wall clock must never acquire the carrier's default timezone.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-](?:(?:0\d|1[0-3]):?[0-5]\d|14:?00))$/i.test(raw)) return null;
  return explicitOffsetTime(raw)?.iso ?? null;
}

// The scan that leaves a country: "Item Leaving the UK", or "Item Leaving overseas" placed in the country of origin.
const LEAVING = /^item leaving\b/i;
// The scan that leaves the UK on mail going abroad.
const LEAVING_THE_UK = /^item leaving the uk\b/i;
/** The country a scan's place is, or ends with. */
const placeCountry = (location: string) => countryCode(/(?:^|,)\s*([^,]+)$/.exec(location)?.[1]);

/**
 * A scan abroad names its country as, or after, the place. A European partner's
 * scan, and an unplaced one in a European destination country, carries a
 * clock twice the UK's offset ahead of UTC under the UK's offset, or Swiss time in Switzerland, and is read on
 * that clock (`royalMailRelayClock`). A partner's facility can go by its bare
 * name, without a country: it is in the destination when the wording says so or when it comes after the
 * scan that leaves the UK on mail bound for a European country (`leftUk`), and in
 * the country of origin when it comes before the scan that leaves that country
 * (`departure`). A Dutch delivery office's arrival came a minute after the three
 * partner scans placed in the Netherlands before it, on their clock, three times.
 * A scan placed in Australia or the United States, or at a USPS facility, or without a place after
 * the scan that leaves the UK for one of the two, keeps the wall clock under the offset Royal Mail
 * labels that country's offices with (`royalMailPartnerWall`), for its place to date. Null for any other scan:
 * beyond Europe, Royal Mail's label is otherwise the scan's instant, as at home. The South African post's own tracker dates a South
 * African office's scans at those instants.
 */
function abroadClock(raw: string, location: string, description: string, destination: string | null,
  departure: number | null, leftUk: number | null): { time: string } | { local_time: string } | null {
  const label = eventTime(raw);
  if (!label) return null;
  const labelled = royalMailPartnerCountry(location)
    ?? (!location && leftUk !== null && Date.parse(label) > leftUk && royalMailLabelsPartners(destination) ? destination : null);
  const partner = royalMailPartnerWall(labelled, DateTime.fromISO(label, { setZone: true }));
  if (partner) return { local_time: partner };
  const country = placeCountry(location);
  const bare = partnerPlace(location) && Boolean(location);
  const sent = bare && departure !== null && Date.parse(label) < departure;
  const relayed = country ? europeanAbroad(country)
    : destinationRelay(location, description, destination) || sent
      || bare && leftUk !== null && Date.parse(label) > leftUk && europeanAbroad(destination);
  if (!relayed) return null;
  const wall = DateTime.fromISO(raw, { setZone: true }).toISO({ includeOffset: false, suppressMilliseconds: true });
  if (!wall) return null;
  const placed = isoTime(wall, royalMailRelayClock(wall, country ?? (sent ? null : destination)));
  return placed ? { time: placed.iso } : { local_time: wall };
}

// Royal Mail appends a Post Office branch's postcode in brackets, and an
// overseas partner can report a delivery office by postcode alone.
const POSTCODE = /^(?:[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}|\d{3,10}(?:-\d{3,4})?)$/i;

/** A scan's place without postcodes, as its clock and its wording read it. */
function placeName(value: unknown): string {
  const text = cleanScalar(value, 250).replace(/\s*\[([^\]]*)\]$/, (bracket, inner: string) => POSTCODE.test(inner.trim()) ? '' : bracket);
  return POSTCODE.test(text) ? '' : text;
}

const DIGITS_ONLY = /^[\d-]+$/;
// The first half of a Canadian postcode, which Canada Post's scans can be placed by: "A1A".
const CANADIAN_AREA = /^[A-Z]\d[A-Z]$/;

/**
 * A scan's place with its postcode as a part of its own: "Example Post Office, ZZ9 9ZZ". A postcode that stands alone
 * in digits, or the half of a Canadian one, is an overseas partner's, so the country the item goes to follows it.
 */
function scanPlace(value: unknown, destination: string | null): string {
  const text = cleanScalar(value, 250).replace(/\s*\[([^\]]*)\]$/, (bracket, inner: string) => POSTCODE.test(inner.trim()) ? `, ${inner.trim()}` : bracket);
  if (CANADIAN_AREA.test(text) && destination === 'CA') return `${text}, ${destination}`;
  return POSTCODE.test(text) && DIGITS_ONLY.test(text) && destination && !ROYAL_MAIL_HOME.has(destination) ? `${text}, ${destination}` : text;
}

/** A scan's office without the postcode after it, which one of two rows can lack. */
const officeOf = (place: string | null | undefined): string => (place ?? '').replace(/, ([^,]+)$/, (part, code: string) => POSTCODE.test(code) ? '' : part);

// How Royal Mail shortens its own offices' names: "Example DO", "Example CSP".
const OFFICE_KINDS: ReadonlyArray<readonly [RegExp, string]> = [[/ DO$/, ' Delivery Office'], [/ CSP$/, ' Customer Service Point']];

/**
 * The place where an item waits, or where it was collected: that of the scan that kept it there, with the postcode
 * Royal Mail gives a branch or a locker on a line of its own.
 */
function pickupPoint(stage: string | undefined, events: readonly CarrierEvent[]): string {
  if (stage !== 'ready_for_pickup' && stage !== 'delivered') return '';
  const waiting = events.find(event => event.stage === 'ready_for_pickup');
  const code = waiting?.provider_code ?? '';
  // From the delivery office the item can also go to the door without another scan: only its own collection was there.
  const collected = stage === 'delivered' ? events.find(event => event.stage === 'delivered')?.provider_code ?? '' : '';
  if (!AT_COLLECTION_POINT.has(code) && !(AT_DELIVERY_OFFICE.has(code) && (stage === 'ready_for_pickup' || COLLECTIONS.has(collected)))) return '';
  const place = waiting?.location ?? '';
  const office = officeOf(place);
  const name = OFFICE_KINDS.reduce((text, [short, whole]) => text.replace(short, whole), office);
  return office === place ? name : `${name}\n${place.slice(office.length + 2)}`;
}

// Royal Mail ends some scans where its page shows the place: "Arrived at", "Item received at",
// "Due to be delivered today by".
const PLACE_FOLLOWS = /\s(at|by)$/i;

/**
 * A scan's wording as a whole sentence. One that ends where Royal Mail's page
 * shows the place takes it; without one, "at" names a Royal Mail office and
 * "by" is dropped.
 */
function sentence(description: string, location: string): string {
  const ending = PLACE_FOLLOWS.exec(description)?.[1]!.toLowerCase();
  if (!ending) return description;
  if (location) return `${description} ${location}`;
  return ending === 'at' ? `${description} a Royal Mail office` : description.replace(PLACE_FOLLOWS, '');
}

// Who signed for a delivered item, as a delivered line names them: "Delivered. Signed for by NAME".
const SIGNER = /\bsigned for by\s*:?\s*(.+?)\s*\.?$/i;

// The fields of a delivery estimate: its day, and the window Royal Mail's Tracking API
// gives as clocks with offsets on that day, such as "08:00:00+01:00".
const ESTIMATE_FIELDS = ['date', 'startOfEstimatedWindow', 'endOfEstimatedWindow'] as const;

/** A reply's delivery estimate, its fields and nothing else, when it names a day. */
export function royalMailEstimate(value: unknown): { estimatedDelivery?: Record<string, unknown> } {
  if (!isRecord(value) || typeof value.date !== 'string' || !value.date.trim()) return {};
  return { estimatedDelivery: Object.fromEntries(ESTIMATE_FIELDS.flatMap(field => value[field] === undefined ? [] : [[field, value[field]]])) };
}

/**
 * A delivery estimate: the window its start and end give on its day, or else
 * its calendar day. A window that opens at midnight is no slot, only the day up to the end of its rounds.
 */
function expectedDelivery(value: unknown): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const day = isRecord(value) ? /^\d{4}-\d{2}-\d{2}/.exec(cleanScalar(value.date, 64))?.[0] : undefined;
  if (!isRecord(value) || !day || !DateTime.fromISO(day).isValid) return { expected_delivery: null };
  // A clock with its offset on that day, or a timestamp of that day.
  const clock = (edge: unknown) => {
    const text = cleanScalar(edge, 64);
    return eventTime(/^\d{2}:\d{2}/.test(text) ? `${day}T${text}` : text.startsWith(`${day}T`) ? text : '');
  };
  const start = clock(value.startOfEstimatedWindow);
  const end = clock(value.endOfEstimatedWindow);
  return start && end && Date.parse(start) < Date.parse(end) && !start.includes('T00:00')
    ? { expected_delivery_from: start, expected_delivery: end } : { expected_delivery: day };
}

/** The summary's longer sentence, with what Royal Mail does next, without its page's Markdown and line breaks. */
function summaryLine(value: unknown): string {
  return typeof value !== 'string' ? '' : clean(value.replace(/<[^<>]*>/g, ' ').replace(/\[([^[\]]+)\]\([^()\s]*\)/g, '$1').replace(/\*\*/g, ''), 600);
}

const hasCode = (errors: readonly unknown[], code: string) => errors.some(error => isRecord(error)
  && (error.errorCode === code || error.code === code));

/**
 * Royal Mail's answers about the reference itself, not a failing route, all under HTTP 404.
 * E1142, "unable to confirm the status", is its reply for a reference it cannot locate, which
 * its tracking application files as not found; an item can be unknown until its first scan.
 * E1283 says the reference's service is not tracked. Both stay inconclusive. E1284 comes for an
 * item it lists, a reference E1142 answered before, whose service "only provides delivery
 * confirmation", until the first delivery attempt. Another E1 code is about the reference as
 * well, where E0 codes are technical: it stays inconclusive and names no outage.
 */
export function royalMailUnconfirmed(errors: readonly unknown[]): IndeterminateError | null {
  if (hasCode(errors, 'E1142')) {
    return new IndeterminateError('Royal Mail', 'Royal Mail could not confirm the tracking status', { reason: 'portal_not_found' });
  }
  if (hasCode(errors, 'E1283')) return new IndeterminateError('Royal Mail', 'Royal Mail does not track this service');
  if (hasCode(errors, 'E1284')) {
    return new NoHistoryError('Royal Mail', 'Royal Mail reports this item once it tries to deliver it', { reason: 'listed' });
  }
  const other = errors.map(error => isRecord(error) ? cleanScalar(error.errorCode ?? error.code) : '').find(code => /^E1\d{3}$/.test(code));
  return other ? new IndeterminateError('Royal Mail', `Royal Mail answered ${other} for the reference`) : null;
}

/**
 * Only the field vocabulary consumed by the public tracking application. `historyFollows` is for a summary checked by
 * itself while the events reply is still to come: one without a status then passes, as the newest scan gives it.
 */
export function parseRoyalMailTrackingResponse(payload: unknown, trackingNumber: string, historyFollows = false): CarrierResult {
  const number = normalizeRoyalMailNumber(trackingNumber);
  if (!isRecord(payload)) throw new SchemaError('Royal Mail', 'Royal Mail returned an invalid tracking response');
  const errors = Array.isArray(payload.errors) ? payload.errors.filter(isRecord) : [];
  if (errors.some(error => error.errorCode === 'E0015' || error.code === 'E0015')) {
    throw new ChallengeError('Royal Mail', 'Royal Mail denied the tracking session');
  }
  if (String(payload.httpCode) === '429') throw new RateLimitedError('Royal Mail');
  if (errors.length) throw royalMailUnconfirmed(errors) ?? new IndeterminateError('Royal Mail', 'Royal Mail could not confirm the tracking status');
  const mailpiece = payload.mailPieces;
  // Both summary and events endpoints return one object, not the array used by the
  // recent-items endpoint. Never treat a gateway 404 or schema drift as not-found.
  if (!isRecord(mailpiece) || !isRecord(mailpiece.summary)) {
    throw new SchemaError('Royal Mail', 'Royal Mail returned an invalid tracking response');
  }
  if (cleanScalar(mailpiece.mailPieceId).toUpperCase() !== number) {
    throw new SchemaError('Royal Mail', 'Royal Mail did not return the requested parcel');
  }
  const summary = mailpiece.summary;
  const summaryText = cleanScalar(summary.statusDescription).replace(/\*\*/g, '').trim();
  if (mailpiece.events !== undefined && !Array.isArray(mailpiece.events)) {
    throw new SchemaError('Royal Mail', 'Royal Mail returned invalid tracking events');
  }
  // A scan can come without a wording, its code and clock alone, beside a summary without a status: it says nothing and is
  // left out while the history has others.
  const given: unknown[] = Array.isArray(mailpiece.events) ? mailpiece.events : [];
  const named = given.filter(raw => !isRecord(raw) || cleanScalar(raw.eventName).replace(/\*\*/g, '').trim());
  const listed = named.length ? named : given;
  // The summary repeats the newest scan's code, wording, clock and place as the history lists them. The
  // history can lag it by minutes, a delivery missing from it: a summary scan newer than every listed one
  // is that scan, and keeps the history's form for when the history lists it.
  const lastScan = { eventCode: summary.lastEventCode, eventName: summary.lastEventName,
    eventDateTime: summary.lastEventDateTime, locationName: summary.lastEventLocationName };
  const lastAt = Date.parse(eventTime(lastScan.eventDateTime) ?? '');
  const scans = listed.length && cleanScalar(lastScan.eventName) && cleanScalar(lastScan.eventCode, 64) && Number.isFinite(lastAt)
    && listed.every(raw => isRecord(raw) && Date.parse(eventTime(raw.eventDateTime) ?? '') < lastAt) ? [lastScan, ...listed] : listed;
  // Only the full-history reply names the destination, and not always.
  const destination = cleanScalar(summary.destinationCountryCode, 8);
  const destinationCountry = /^[A-Z]{2}$/.test(destination) ? destination : null;
  // Without it, an unplaced scan in the destination country is in the country the scans abroad name.
  const abroadCountry = destinationCountry ?? scans.slice(0, MAX_EVENTS_TO_INSPECT)
    .map(raw => isRecord(raw) ? placeCountry(placeName(raw.locationName)) : null).find(country => country && !ROYAL_MAIL_HOME.has(country)) ?? null;
  // Mail from abroad names its country of origin on the scan that leaves it, as Royal Mail labels it.
  const departure = scans.slice(0, MAX_EVENTS_TO_INSPECT).flatMap((raw) => {
    if (!isRecord(raw) || !LEAVING.test(cleanScalar(raw.eventName).replace(/\*\*/g, '').trim())
      || !europeanAbroad(placeCountry(placeName(raw.locationName)))) return [];
    const label = eventTime(raw.eventDateTime);
    return label ? [Date.parse(label)] : [];
  }).reduce<number | null>((latest, at) => (latest === null || at > latest ? at : latest), null);
  // Mail going abroad leaves the UK on the scan that says so.
  const leftUk = scans.slice(0, MAX_EVENTS_TO_INSPECT).flatMap((raw) => {
    if (!isRecord(raw) || !LEAVING_THE_UK.test(cleanScalar(raw.eventName).replace(/\*\*/g, '').trim())) return [];
    const label = eventTime(raw.eventDateTime);
    return label ? [Date.parse(label)] : [];
  }).reduce<number | null>((latest, at) => (latest === null || at > latest ? at : latest), null);
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  const abroad = new Map<string, { time: string } | { local_time: string }>();
  for (const raw of scans.slice(0, MAX_EVENTS_TO_INSPECT)) {
    if (!isRecord(raw)) throw new SchemaError('Royal Mail', 'Royal Mail returned invalid tracking events');
    // The website returns Markdown emphasis, including "**Delivered by**".
    // Normalize it before classification.
    const description = cleanScalar(raw.eventName).replace(/\*\*/g, '').trim();
    if (!description) throw new SchemaError('Royal Mail', 'Royal Mail returned invalid tracking events');
    const code = cleanScalar(raw.eventCode, 64);
    const mapped = royalMailEventStage(code);
    const stage = royalMailScanStage(code, description);
    const timeText = cleanScalar(raw.eventDateTime, 64);
    const location = placeName(raw.locationName);
    const clock = abroadClock(timeText, location, description, abroadCountry, departure, leftUk);
    // A delivery office's ZIP code alone says its zone only with its country, which the scans before it name when the
    // reply names no destination.
    const place = scanPlace(raw.locationName, destinationCountry ?? (clock && 'local_time' in clock && !location ? abroadCountry : null));
    if (clock && !abroad.has(timeText)) abroad.set(timeText, clock);
    const time = clock ? ('time' in clock ? clock.time : null) : eventTime(raw.eventDateTime);
    const event: CarrierEvent = {
      ...(clock ?? (time ? { time } : {})),
      ...(!time && !clock && timeText ? { provider_time_text: timeText } : {}),
      ...(place ? { location: place } : {}),
      description: sentence(description, location),
      ...(stage ? { stage } : {}),
      ...(mapped ? { stage_source: 'carrier_map' } : {}),
      ...(/^[A-Za-z0-9_-]+$/.test(code) ? { provider_code: code } : {}),
    };
    const identity = JSON.stringify([time ?? timeText, place, event.description]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    events.push(event);
  }
  // Royal Mail can tell one scan abroad twice at one clock, under two codes and the same wording, one copy
  // naming the country after the office ("OFFICE" and "OFFICE, Country"): the copy with the shorter place is left out.
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const { time, local_time: local, description, location } = events[index]!;
    if (location && (time ?? local) && events.some(other => other.time === time && other.local_time === local
      && other.description === description && other.location?.startsWith(`${location}, `))) events.splice(index, 1);
  }
  // Royal Mail also sorts the history; upstream order is not guaranteed.
  // A partial comparator can move resolved scans across unresolved overseas
  // clocks. Preserve provider order unless every scan denotes an instant.
  let receiptAccepted = false;
  if (events.every(event => event.time)) {
    if (listsNewestFirst(events) === false) events.reverse();
    events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
    // Mail a sender hands in at a parcel hub or a mail centre, or a collection
    // one of them receives first, has no acceptance scan before that receipt,
    // which the summary then calls "We've got it".
    // The delivery office's own delivery scan just before its hand-over to a collection point, at
    // the same office, is that hand-over: the item still waits for its recipient. So is that scan
    // just before the collection point's own "Available for collection", without the hand-over.
    for (const [index, event] of events.entries()) {
      if (!TO_BRANCH.has(event.provider_code ?? '') && event.provider_code !== 'EVPLA') continue;
      const before = events.slice(index + 1).find(older => older.stage && older.stage !== 'pending');
      if (before?.provider_code === 'EVKOP' && before.stage === 'delivered'
        && (event.provider_code === 'EVPLA' || officeOf(before.location) === officeOf(event.location))) before.stage = 'in_transit';
    }
    // The delivery office keeping the item right after its round ("Item Retention"): the round came back with it, and the
    // next one has its own scan.
    for (const [index, event] of events.entries()) {
      if (event.provider_code === 'EVNRT' && !event.stage && events[index + 1]?.stage === 'out_for_delivery') {
        Object.assign(event, { stage: 'in_transit', stage_source: 'carrier_map' });
      }
    }
    const first = [...events].reverse().find(event => event.stage !== 'registered' && event.stage !== 'pending');
    if (first?.stage === 'in_transit' && FIRST_RECEIPTS.has(first.provider_code ?? '')) {
      first.stage = 'accepted';
      receiptAccepted = true;
    }
  }
  // A receipt worded as an acceptance after a scan that moved the item is the item going on: a post
  // abroad telling its lodging again after the item left, or an office abroad receiving it.
  let moved = false;
  for (const event of listsNewestFirst(events) === false ? events : [...events].reverse()) {
    if (moved && event.stage === 'accepted' && !event.stage_source) event.stage = 'in_transit';
    else if (event.stage && MOVED.has(event.stage)) moved = true;
  }
  // Mail from abroad reaches Royal Mail's own centre once and is told twice, seconds apart: as the centre's receipt
  // ("Heathrow International LC") and as the destination post's ("LANGLEY HWDC, United Kingdom"). The centre's stays.
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const { time, provider_code: code, description, location } = events[index]!;
    if (code === 'EVJOE' && time && ROYAL_MAIL_HOME.has(placeCountry(location ?? '') ?? '') && events.some(other => other.provider_code === 'EVDAV'
      && other.time && other.location && other.description === description
      && Math.abs(Date.parse(other.time) - Date.parse(time)) < TOLD_TWICE_MS)) events.splice(index, 1);
  }
  const trimmed = events.slice(0, MAX_EVENTS_TO_RETURN);
  const summaryCategory = cleanScalar(summary.statusCategory);
  const newest = trimmed[0];
  // A summary can come without a status or a category, a missed delivery's for instance: its newest scan is the status.
  const wordless = !summaryText && !summaryCategory;
  const statusText = summaryText || summaryCategory || newest?.description || cleanScalar(lastScan.eventName).replace(/\*\*/g, '').trim();
  if (!statusText && !historyFollows) throw new SchemaError('Royal Mail', 'Royal Mail returned no usable tracking status');
  // The summary repeats the newest scan's label, which a scan abroad corrects.
  const lastText = cleanScalar(summary.lastEventDateTime, 64);
  const lastClock = abroad.get(lastText);
  const lastTime = lastClock ? ('time' in lastClock ? lastClock.time : null) : eventTime(lastText);
  const lastLocal = lastClock && 'local_time' in lastClock ? lastClock.local_time : undefined;
  // A summary category groups several scans: "Ready for Delivery" covers the delivery office's
  // receipt and the day's round, "We've got it" the acceptance and the mail centre's receipt after
  // a drop-off. When it repeats the newest scan, a round, customs or receipt scan's code places the
  // parcel further along. Receipts after a first receipt, the acceptance itself, stay under it.
  // "Pending" is also the category of an item at customs abroad, one whose address the round could not reach and one
  // readied for another round: its own words, or else its newest scan, say where it is.
  const category = royalMailSummaryStage(summaryCategory, statusText) ?? undefined;
  const worded = category !== 'pending' ? category
    : royalMailStage(statusText) ?? (MOVED.has(newest?.stage ?? '') ? newest?.stage as Stage : category);
  // The newest scan's code tells where the item is when that scan came without a wording.
  const lastCode = cleanScalar(summary.lastEventCode, 64);
  const unworded = given.length > listed.length && lastCode !== newest?.provider_code ? royalMailEventStage(lastCode) : undefined;
  const summaryStage = (wordless ? unworded ?? newest?.stage as Stage | undefined ?? royalMailEventStage(lastCode) : null) ?? worded;
  const repeated = newest?.stage_source === 'carrier_map' && !(receiptAccepted && newest.stage === 'in_transit')
    && (Boolean(lastTime) && lastTime === newest.time || Boolean(lastLocal) && lastLocal === newest.local_time
      || events.every(event => event.time) && cleanScalar(summary.lastEventCode, 64) === newest.provider_code);
  // "Delivery attempted" also covers the item then kept for collection or redelivery, which the scan says.
  const kept = summaryStage === 'failed_attempt' && newest?.stage === 'ready_for_pickup';
  // A summary that calls the item ready to collect on the hand-over to the collection point, before the branch's
  // own "Available for collection", makes that hand-over the item ready for its recipient.
  if (repeated && summaryStage === 'ready_for_pickup' && TO_BRANCH.has(newest.provider_code ?? '')) newest.stage = 'ready_for_pickup';
  // A summary filed as returned to sender whose own words name no return ("Sorry, we couldn't deliver your parcel"),
  // over the round that could not deliver, is that missed delivery: such an item went out on a round again.
  const missed = summaryStage === 'returned' && newest?.stage === 'failed_attempt' && royalMailStage(statusText) !== 'returned';
  // Nor has the sender the item while the summary's words, or the scan of the same clock, only send it back.
  const sentBack = newest?.stage === 'exception' && (lastTime ? lastTime === newest.time : lastLocal ? lastLocal === newest.local_time
    : cleanScalar(summary.lastEventCode, 64) === newest.provider_code);
  const goingBack = summaryStage === 'returned' && (royalMailReturning(statusText) || sentBack);
  // Nor while mail centres go on scanning it after that missed delivery: it goes back or out again, a problem either way.
  const stillMoving = summaryStage === 'returned' && newest?.stage === 'in_transit' && royalMailStage(statusText) !== 'returned';
  if (stillMoving) {
    // Those scans are where the problem goes on: the summary names only the round before them.
    const problem = trimmed.findIndex(event => event.stage === 'failed_attempt' || event.stage === 'exception');
    for (const event of trimmed.slice(0, problem < 0 ? 1 : problem)) if (event.stage === 'in_transit') event.stage = 'exception';
  }
  const stage = goingBack || stillMoving ? 'exception' : repeated && (kept || missed || furtherAlong(summaryStage, newest.stage)) ? newest.stage as Stage : summaryStage;
  const delivered = stage === 'delivered';
  // A summary that calls the item collected or delivered on a Customer Service Point's collection
  // makes that collection the recipient's: the delivery.
  const newestClock = newest?.time ?? newest?.local_time ?? newest?.provider_time_text;
  const sameCollection = lastText && newestClock
    ? (lastTime && newest?.time ? Date.parse(lastTime) === Date.parse(newest.time) : lastText === newestClock)
    : lastCode === newest?.provider_code;
  if (delivered && newest && !newest.stage && COLLECTIONS.has(newest.provider_code ?? '')
    && !trimmed.some(event => event.stage === 'delivered')
    && sameCollection) {
    newest.stage = 'delivered';
    newest.stage_source = 'carrier_map';
  }
  const deliveredAt = !delivered ? null : trimmed.find(event => event.stage === 'delivered' && event.time)?.time
    ?? (COLLECTIONS.has(lastCode) || royalMailEventStage(lastCode) === 'delivered' ? lastTime : null);
  // No delivery is to come for an item that waits to be collected or goes back.
  const estimate = delivered || goingBack || stage === 'ready_for_pickup' ? null : expectedDelivery(mailpiece.estimatedDelivery);
  const signer = !delivered ? '' : cleanScalar(SIGNER.exec(trimmed.find(event => event.stage === 'delivered')?.description ?? '')?.[1]
    ?? SIGNER.exec(statusText)?.[1], 120);
  const point = pickupPoint(stage ?? undefined, trimmed);
  const service = cleanScalar(summary.productName, 80).replace(/\s*[™®]/gu, '').trim();
  return {
    status: stage ? statusForStage(stage) : 'unknown',
    ...(stage ? { current_stage: stage } : {}),
    last_status_text: delivered ? sentence(statusText, '') : statusText,
    ...waitingReason(stage, summaryLine(summary.summaryLine)),
    last_update: lastClock ? lastTime : lastTime || trimmed[0]?.time || null,
    ...(lastLocal ? { last_update_local: lastLocal } : {}),
    expected_delivery: estimate?.expected_delivery ?? null,
    ...(estimate?.expected_delivery_from ? { expected_delivery_from: estimate.expected_delivery_from } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(destinationCountry ? { destination_country: destinationCountry } : {}),
    ...(service ? { service_name: service } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(point ? { pickup_point: point } : {}),
    events: trimmed,
    ...(trimmed.length ? {} : { summary_only: true }),
  };
}

/**
 * The page the browser rendered, read only to tell a bot challenge from an
 * inconclusive load. Rendered text never decides not-found: only the
 * structured reply does.
 */
export function parseRoyalMailTrackingHtml(page: string): 'challenged' | 'inconclusive' {
  const $ = load(page);
  $('script, style, noscript').remove();
  const visible = clean($('body').text(), 20_000);
  if (/access denied|just a moment|attention required|are you a robot|verify you are human|before you proceed|unusual traffic/i.test(visible)) {
    return 'challenged';
  }
  return 'inconclusive';
}
