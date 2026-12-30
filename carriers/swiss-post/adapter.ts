import { load } from '../../core/transport/html.js';
import { lookupBudget, readerLanguage, type AdapterFactory, type LookupBudget, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, MaintenanceError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, CarrierStatus } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { collectByDay, lastMovement } from '../../core/result/pickup.js';
import type { PickupHours } from '../../core/result/pickupHours.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import type { Stage } from '../../generated/catalog.js';
import { countryCode, countryTimeZone, isoTime } from '../../core/time/index.js';
import { withNetworkRetry } from '../../core/runner/networkRetry.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import {
  FALLBACK_EVENT_LABELS, GLOBAL_STATUS_STAGE, RETURN_STARTS, SENDER_NOTICES, STAGE_STATUS, STATUS_MAP, SWISS_POST_LANGUAGES, swissPostEventStage,
  swissPostRevoked, type SwissPostLanguage,
} from './status.js';
import { DESTINATION_EVENTS, PRE_ADVICE, PRE_ADVICE_ZONE, swissPostOriginZone } from './clock.js';
import { swissPostHours, swissPostPoint, swissPostPointId, swissPostPointUrl } from './points.js';

// «My consignments», Swiss Post's public tracker, asks this API without a session: a search by
// number gives each matching item's key, and the key gives the item with its scans.
const API_BASE = 'https://mys.post.ch/mailpiece-tracking-api/logistics/mailpiece/tracking/v2/mailpieces/compact/';
const searchUrl = (number: string) =>
  `${API_BASE}?${new URLSearchParams({ mailpieceId: number, includeAvailableServices: 'false' })}`;
const detailUrl = (key: string) => `${API_BASE}${encodeURIComponent(key)}/detail`;
const PROVIDER = 'Swiss Post';
const REQUEST_TIMEOUT_MS = 10_000;
/** Scans read from one reply, and the newest of them returned once they are sorted. */
const MAX_EVENTS_TO_INSPECT = 500;
const MAX_EVENTS_TO_RETURN = 100;
/** The search and the item, each sent at most twice at its own bound. */
const DEFAULT_BUDGET_MS = 4 * REQUEST_TIMEOUT_MS;
/** A request's own timer can fire a few milliseconds before the budget's clock runs out. */
const BUDGET_SLACK_MS = 5;
/**
 * How long before the shipment's first scan another item under its number may have last changed and
 * still be a record of the same parcel, not of an older one the number was given to before.
 */
const SAME_PARCEL_GAP_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * The same gap for an item sent abroad whose scans are all the destination post's: an item is posted first, so
 * these continue another record. Long enough for a stay in customs, and shorter than the year a postal number is kept.
 */
const SAME_EXPORT_GAP_MS = 180 * 24 * 60 * 60 * 1000;
/** Other records of one parcel whose scans are read beside the shipment's. */
const MAX_OTHER_RECORDS = 2;
const headers = (language: SwissPostLanguage) => ({
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/121.0.0.0 Safari/537.36',
  Accept: 'application/json',
  'Accept-Language': language,
  Referer: 'https://mys.post.ch/my-consignments/',
});

/** The refresh on Swiss Post's outage page: to `sorry.post.ch`, its own page for an unplanned outage. */
const OUTAGE_REFRESH = /^\s*\d+(?:\.\d*)?\s*[;,]\s*(?:url\s*=\s*)?(["']?)https?:\/\/sorry\.post\.ch\/?\1\s*$/i;

const REDIRECTS = [301, 302, 303, 307, 308];
/** The tracker answers an unknown number with an empty list, so a missing page means the API moved. */
const GONE = [404, 410];
/** Swiss Post's page for planned maintenance, in any of its languages, where its services redirect while closed. */
const MAINTENANCE_PAGE = /^https:\/\/www\.post\.ch\/[a-z]{2}\/pages\/maintenance\/?(?:[?#].*)?$/i;

/**
 * One call to the API. It redirects only when Swiss Post sends its visitors elsewhere: to its
 * maintenance page, which says the service is closed, or anywhere else, which is no tracking answer.
 * A missing page is no answer either: not a missing parcel.
 */
async function swissPostReply(url: string, init: RequestInit, signal: AbortSignal | null | undefined, timeoutMs: number, fetcher: typeof fetch) {
  const reply = await fetchBounded(url, { ...init, signal }, {
    provider: 'Swiss Post tracking', timeoutMs, fetcher, redirect: 'manual', allowHttpStatuses: [...REDIRECTS, ...GONE],
  });
  if (GONE.includes(reply.response.status)) throw new TransportError(PROVIDER, 'Swiss Post no longer serves this tracking call');
  if (!REDIRECTS.includes(reply.response.status)) return reply;
  let target = '';
  try { target = new URL(reply.response.headers.get('location') ?? '', url).href; } catch { /* no address */ }
  if (MAINTENANCE_PAGE.test(target)) throw new MaintenanceError(PROVIDER, 'Swiss Post tracking is closed for maintenance');
  throw new TransportError(PROVIDER, 'Swiss Post redirected its tracking service');
}

/**
 * A reply's JSON. While the service is down, a call can answer, even with HTTP 200, with Swiss
 * Post's outage page, which only refreshes to `sorry.post.ch`. That says nothing about the
 * shipment, so it is inconclusive; any other reply that does not parse stays malformed.
 */
function swissPostJson(bytes: Uint8Array): unknown {
  try {
    return parseJsonBytes(bytes, PROVIDER);
  } catch (cause) {
    const $ = load(decodeText(bytes));
    const outage = $('meta').filter((_, meta) => /^\s*refresh\s*$/i.test($(meta).attr('http-equiv') ?? '')
      && OUTAGE_REFRESH.test($(meta).attr('content') ?? '')).length > 0;
    if (outage) throw new IndeterminateError(PROVIDER, 'Swiss Post returned its outage page instead of tracking data', { cause });
    throw cause;
  }
}

export interface SwissPostOptions {
  /** Test seam; production uses the global fetch. */
  fetcher?: typeof fetch;
}

/**
 * Trim and cap without collapsing inner whitespace: Swiss Post's wording is
 * shown as the carrier writes it, so `core/transport`'s `clean` is
 * deliberately not used here.
 */
function text(value: unknown, limit = 500): string {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
    ? String(value).trim().slice(0, limit) : '';
}

const record = (value: unknown): JsonObject => (isRecord(value) ? value : {});

/** Whether the lookup was cancelled or has spent its budget, rather than a request failing on its own. */
function ended(budget: LookupBudget): boolean {
  return budget.signal.aborted || budget.remainingMs() <= BUDGET_SLACK_MS;
}

function comparableShipmentNumber(value: unknown): string {
  return text(value, 64).replace(/[\s.-]/g, '').toUpperCase();
}

const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(?:Z|[+-]\d{2}:?\d{2})?$/i;

/** A timestamp as sent, with the seconds the tracker leaves out when they are zero written back. */
function withSeconds(value: string): string {
  return value.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?=Z|[+-]\d{2}:?\d{2}$|$)/i, '$1:00');
}

/** A bound's day and wall clock, as the tracker's page reads them from the offset it is sent with. */
function boundParts(value: unknown): { day: string; clock: string } | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(text(value, 40));
  return match ? { day: match[1]!, clock: match[2]! } : null;
}

/**
 * When the parcel is expected, as the tracker's page shows `status.expectedDelivery`: its day
 * with the time slot when the bounds name one, or the days of a window that spans several, as
 * the page writes "Wed 04.11. – Fri 06.11.". A bound at midnight opens or closes the day, not a slot.
 */
export function swissPostExpectedDelivery(status: JsonObject): { from: string | null; to: string } | null {
  const window = record(status.expectedDelivery);
  const from = boundParts(window.from);
  const to = boundParts(window.to);
  if (from && to && from.day !== to.day) return from.day < to.day ? { from: from.day, to: to.day } : { from: null, to: from.day };
  const day = (from ?? to)?.day;
  if (!day) return null;
  const clocks = [from && from.clock !== '00:00' ? from.clock : null, to && to.clock !== '23:59' ? to.clock : null]
    .filter((clock): clock is string => clock !== null);
  if (clocks.length === 0) return { from: null, to: day };
  if (clocks.length === 1 || clocks[0] === clocks[1]) return { from: null, to: `${day} ${clocks[0]}` };
  return { from: null, to: `${day} ${clocks[0]}–${clocks[1]}` };
}

/** A positive whole measurement, or null. Swiss Post sends 0 for an unmeasured item. */
function measurement(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(text(value, 20));
  return Number.isFinite(number) && number > 0 ? number : null;
}

const measured = (item: JsonObject) => record(record(item.physicalDimensions).details);

/** The item's weight: Swiss Post sends grams. */
function weightKg(item: JsonObject): number | null {
  const grams = measurement(measured(item).weight);
  return grams === null ? null : Math.round(grams) / 1000;
}

/** Length, width and height when measured: Swiss Post sends millimetres; letters often have two. */
function dimensionsText(item: JsonObject): string | null {
  const details = measured(item);
  const centimetres = ['length', 'width', 'height']
    .map((key) => measurement(details[key]))
    .filter((millimetres): millimetres is number => millimetres !== null)
    .map((millimetres) => Math.round(millimetres) / 10);
  return centimetres.length >= 2 ? `${centimetres.join(' × ')} cm` : null;
}

/** Plain text of a wording, in case it carries markup. */
function plain(value: string): string {
  return load(value, {}, false).root().text().trim().slice(0, 500);
}

/**
 * The scan's wording in the reader's language, then the detail the tracker shows under it, as
 * "Delivered — Deposited with authorization for delivery". Without wording, the built-in label.
 */
function eventDescription(event: JsonObject, code: string): string {
  const title = plain(text(event.title));
  const detail = plain(text(record(event.additionalInformation).information));
  const description = title && detail && detail !== title ? `${title} — ${detail}` : title || detail;
  return description || FALLBACK_EVENT_LABELS[code] || code || 'Tracking update';
}

/**
 * Operational scan location: the facility's name and postcode, or an explicit country when the
 * name is absent. A postcode alone places nothing.
 */
function eventLocation(event: JsonObject): string {
  const place = record(event.location);
  const city = text(place.city, 100);
  const postcode = text(place.zipCode, 30);
  const country = countryCode(place.country);
  if (!city) return country && country !== 'ZZ' ? country : '';
  return [city, postcode].filter(Boolean).join(' ').slice(0, 160);
}

/**
 * The code as the former tracker wrote it, and as stored scans carry it: the item's type, a
 * star, its product and the scan's own code, as `PARCEL.*.2.1202`. The bare code stands alone
 * when the item has no type or product.
 */
function providerCode(item: JsonObject, code: string): string {
  const type = text(item.type, 20);
  const product = text(record(item.product).code, 20);
  return /^[A-Z_]+$/.test(type) && /^\w+$/.test(product) ? `${type}.*.${product}.${code}` : code;
}

/**
 * Local ordering policy: event timestamps are read only to sort. Values without
 * an offset are treated as UTC for that comparison, which keeps the ordering
 * stable without rewriting the string the carrier sent — the event keeps the
 * carrier's own `timestamp`, but for the clocks [clock.ts](clock.ts) lists.
 */
function timestamp(value: string): number {
  const explicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const parsed = Date.parse(explicitZone ? value : `${value}Z`);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

/**
 * A destination post's event, on its country's clock when that keeps one. In a
 * country with several, it keeps Swiss Post's offset, the last guess: hours
 * off, but the reply keeps its instants.
 */
function destinationClock(event: JsonObject, code: string, time: string, destination: string | null): string {
  const place = record(event.location);
  const located = text(place.city, 100) || text(place.zipCode, 30) || text(place.country, 10);
  const wall = WALL_CLOCK.exec(time)?.[1];
  if (!destination || located || !wall || !DESTINATION_EVENTS.has(code)) return time;
  const zone = countryTimeZone(destination);
  return (zone ? isoTime(wall, zone)?.iso : null) ?? time;
}

/** An origin office's event on a parcel from abroad, on that office's clock when [clock.ts](clock.ts) lists it. */
function originClock(event: JsonObject, time: string, imported: boolean): string {
  const zone = imported ? swissPostOriginZone(text(record(event.location).city, 100)) : null;
  const wall = WALL_CLOCK.exec(time)?.[1];
  return (zone && wall ? isoTime(wall, zone)?.iso : null) ?? time;
}

/** A consolidator's notice that its letter will shortly be handed over, on its system's clock ([clock.ts](clock.ts)). */
function preAdviceClock(code: string, time: string): string {
  const wall = WALL_CLOCK.exec(time)?.[1];
  if (!wall || code !== PRE_ADVICE) return time;
  return isoTime(wall, PRE_ADVICE_ZONE)?.iso ?? time;
}

/**
 * Ready at a PickPost or My Post 24 point, or a pickup notice left on the round,
 * and the point's own arrival scans.
 */
const PICKUP_READY = new Set(['2101', '2102', '910', '2100']);
const PICKUP_ARRIVAL = new Set(['1001', '1100']);
/** The destination country's import process cancelled, as Swiss Post and as the destination's post report it. */
const IMPORT_CANCELLED = new Set(['811', '911']);
const LEFT_THE_POINT = new Set<string>(['out_for_delivery', 'delivered', 'failed_attempt', 'returned']);
/**
 * Ready at a PickPost or My Post 24 point, in a scan placed at that point. A pickup notice left on
 * the round (`910`, `2100`) is placed at the delivery office, not at the office holding the parcel.
 */
const AT_POINT = new Set(['2101', '2102']);

/**
 * Until when a shipment waits: the day a pickup notice names under its wording ("Deadline to 24.11.2026", in the
 * reader's language), else the end of the collection period the page shows while the shipment waits.
 */
function pickupDeadline(events: readonly CarrierEvent[], stage: Stage | undefined, summary: JsonObject): Pick<CarrierResult, 'pickup_deadline'> {
  const notice = events.find((event) => PICKUP_READY.has(codeOf(event)))?.description ?? '';
  const period = text(summary.status, 100) === 'WAITING_FOR_PICKUP' ? record(summary.pickupPeriod).to : null;
  return collectByDay(stage, / — \D+ (\d{2}\.\d{2}\.\d{4})$/.exec(notice)?.[1] ?? period);
}

const codeOf = (event: CarrierEvent) => event.provider_code?.split('.').at(-1) ?? '';

/**
 * A parcel still waiting at its pickup point when the point scans its arrival
 * after the ready-for-pickup scan: a newest-first history whose newest scan is
 * that arrival, with a ready scan before it and nothing in between that takes
 * the parcel out again.
 */
function heldForPickup(events: readonly CarrierEvent[]): boolean {
  if (!events[0] || !PICKUP_ARRIVAL.has(codeOf(events[0]))) return false;
  const ready = events.findIndex((event) => PICKUP_READY.has(codeOf(event)) && event.stage === 'ready_for_pickup');
  return ready > 0 && events.slice(0, ready).every((event) => !LEFT_THE_POINT.has(event.stage ?? ''));
}

/**
 * The PickPost or My Post 24 point a parcel waits at, or was collected from, from newest-first
 * scans: the point whose scan made it ready for pickup, when it moved no more since, or until its
 * delivery. The point's own arrival scans move nothing. While it waits, as the stage says, notes
 * and orders without a stage leave it there; before a delivery, one ends the search.
 */
function pickupPoint(events: readonly CarrierEvent[], stage: Stage | undefined): string | undefined {
  let scans = events.filter((event) => !PICKUP_ARRIVAL.has(codeOf(event)));
  if (stage === 'delivered') {
    const delivery = scans.findIndex((event) => event.stage === 'delivered');
    if (delivery < 0) return undefined;
    scans = scans.slice(delivery + 1);
  } else if (stage === 'ready_for_pickup') {
    scans = scans.filter((event) => event.stage);
  } else {
    return undefined;
  }
  if (lastMovement(scans) !== 'ready_for_pickup') return undefined;
  const ready = scans.find((event) => event.stage === 'ready_for_pickup')!;
  const place = ready.location ?? '';
  // A scan without a town carries its country alone, which names no point.
  return AT_POINT.has(codeOf(ready)) && place && !/^[A-Z]{2}$/.test(place) ? swissPostPoint(place) : undefined;
}

/** An address's lines as the tracker shows them, or empty. */
function addressLines(value: unknown): string {
  const lines = record(value).address;
  return Array.isArray(lines) ? lines.map((line) => text(line, 200)).filter((line) => /[\p{L}\d]/u.test(line)).join('\n') : '';
}

/** Liechtenstein's postcodes, which Swiss Post serves as its own. */
const LIECHTENSTEIN = /^94(?:8[5-9]|9[0-8])$/;

/**
 * Where a posted item goes: abroad, the country of its delivery address, else that of the
 * destination post whose tracker Swiss Post links (`exportTrackingUrl`), by its country domain or
 * as USPS; at home, Switzerland or Liechtenstein by the delivery address's postcode.
 */
function destinationCountry(item: JsonObject): string | null {
  if (text(item.international, 20) === 'EXPORT') {
    const addressed = countryCode(record(record(item.recipientAddress).details).country);
    if (addressed && addressed !== 'CH' && addressed !== 'ZZ') return addressed;
    let host = '';
    try { host = new URL(text(item.exportTrackingUrl, 500)).hostname.toLowerCase(); } catch { /* no link */ }
    if (/(?:^|\.)usps\.com$/.test(host)) return 'US';
    const domain = /\.([a-z]{2})$/.exec(host)?.[1];
    // The United Kingdom's domain is not its country code.
    const country = domain === 'uk' ? 'GB' : countryCode(domain);
    return country && country !== 'CH' && country !== 'ZZ' ? country : null;
  }
  const postcode = text(record(record(item.recipientAddress).details).zipCode, 10);
  if (!/^\d{4}$/.test(postcode)) return null;
  return LIECHTENSTEIN.test(postcode) ? 'LI' : 'CH';
}

/** The one country the destination post's scans name, for an item sent abroad that names none itself. */
function scannedDestination(item: JsonObject, rawEvents: readonly unknown[]): string | null {
  if (text(item.international, 20) !== 'EXPORT') return null;
  const countries = new Set(rawEvents.map(record).filter((event) => DESTINATION_EVENTS.has(text(event.code, 20)))
    .map((event) => countryCode(record(event.location).country)).filter((country) => country && country !== 'CH' && country !== 'ZZ'));
  return countries.size === 1 ? [...countries][0]! : null;
}

/** The badge Swiss Post puts on an item sent back to its sender, in each of the tracker's languages. */
const RETURN_BADGES = new Set(['return item', 'rücksendung', 'renvoi', 'rinvio']);

/** Swiss Post's own scan of an item's arrival in Switzerland. On an item it sent abroad, that is the item back home. */
const ARRIVAL_IN_SWITZERLAND = '818';

/** Whether the item is on its way back, or back, to its sender. */
function sentBack(item: JsonObject, globalStatus: string): boolean {
  const badges = Array.isArray(item.badges) ? item.badges : [];
  return globalStatus === 'RETURNED'
    || badges.some((badge) => RETURN_BADGES.has(text(record(badge).title, 100).toLocaleLowerCase('de-CH')));
}

/**
 * Whether an item's summary claims the status it gives. A delivered item's summary is titled ("Delivered",
 * "Zugestellt"). An export whose import abroad was cancelled, or that came back, can read DELIVERED untitled: that
 * claims no delivery.
 */
function claimsStatus(item: JsonObject): boolean {
  const summary = record(item.status);
  return text(summary.status, 100) !== 'DELIVERED' || Boolean(text(summary.title, 100) || text(summary.deliveredTimestamp, 100));
}

/** Whether an item's summary alone says where the shipment is: it claims its status, or a badge says the item is sent back. */
const summaryTells = (item: JsonObject): boolean => claimsStatus(item) || sentBack(item, text(record(item.status).status, 100));

/**
 * One item of the tracker's reply, `mailpieces[]` of the search or the item's own detail, and its
 * scans (the detail's `events`). Without scans the summary is the answer, when it tells anything.
 */
export function parseSwissPostShipment(item: JsonObject, rawEvents: unknown[] = []): CarrierResult {
  const summary = record(item.status);
  const globalStatus = text(summary.status, 100);
  const claimed = claimsStatus(item);
  let status: CarrierStatus = (claimed ? STATUS_MAP.get(globalStatus) : undefined) ?? 'in_transit';
  const destination = destinationCountry(item) ?? scannedDestination(item, rawEvents);
  const abroad = destination && destination !== 'CH' && text(item.international, 20) === 'EXPORT' ? destination : null;
  const imported = text(item.international, 20) === 'IMPORT';
  const events: CarrierEvent[] = [];
  for (const rawEvent of rawEvents.slice(0, MAX_EVENTS_TO_INSPECT)) {
    if (!isRecord(rawEvent)) continue;
    const time = withSeconds(text(rawEvent.timestamp, 100));
    const code = text(rawEvent.code, 20);
    if (!time || !code) continue;
    const description = eventDescription(rawEvent, code);
    const event: CarrierEvent = {
      time: preAdviceClock(code, originClock(rawEvent, destinationClock(rawEvent, code, time, abroad), imported)),
      location: eventLocation(rawEvent),
      description,
      provider_code: providerCode(item, code),
    };
    const stage = swissPostRevoked(description) ? undefined : swissPostEventStage(code);
    if (stage) event.stage = stage;
    events.push(event);
  }
  // Swiss Post can list one scan twice at one instant, once with its place and once without;
  // the copy without a place adds nothing.
  const scan = (event: CarrierEvent) => [event.provider_code, event.time, event.description, event.stage].join('\u0000');
  const placed = new Set(events.filter((event) => event.location).map(scan));
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (!events[index]!.location && placed.has(scan(events[index]!))) events.splice(index, 1);
  }
  if (events.length === 0 && !summaryTells(item)) {
    throw new NoHistoryError(PROVIDER, 'Swiss Post lists the shipment without its scans', { reason: 'listed' });
  }
  // The whole history is ordered before it is capped, so the newest scans are the ones kept.
  if (listsNewestFirst(events) === false) events.reverse();
  events.sort((left, right) => timestamp(right.time ?? '') - timestamp(left.time ?? ''));
  // A sender's data (`SENDER_NOTICES`) can reach Swiss Post after the posting it announces: it moves nothing, so it
  // keeps the stage of the scan before it, oldest first so that one notice can follow another.
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (!SENDER_NOTICES.has(event.provider_code?.split('.').at(-1) ?? '') || swissPostRevoked(event.description ?? '')) continue;
    const before = events.slice(index + 1).find((older) => older.stage)?.stage;
    Object.assign(event, { stage: before ?? 'registered', stage_source: 'none' });
  }
  // After the scan that turns the item back, the scans are the way to its sender. An item sent back from
  // abroad has no such scan: its way home starts at the latest with its arrival in Switzerland.
  const comesHome = text(item.international, 20) === 'EXPORT' && sentBack(item, globalStatus);
  const oldestScan = (starts: (code: string) => boolean) => events.map((event) => starts(codeOf(event))
    && !swissPostRevoked(event.description ?? '')).lastIndexOf(true);
  const turned = Math.max(oldestScan((code) => RETURN_STARTS.has(code)), comesHome ? oldestScan((code) => code === ARRIVAL_IN_SWITZERLAND) + 1 : 0);
  for (const event of events.slice(0, turned)) {
    if (event.stage) event.stage = returnLegStage(event.stage as Stage);
    event.provider_leg = 'return';
  }
  const truncated = rawEvents.length > MAX_EVENTS_TO_INSPECT || events.length > MAX_EVENTS_TO_RETURN;
  // The newest scan's own stage leads; the shipment summary fills in when that
  // scan has none (an enquiry note, an unmapped code, or no scans at all), and
  // the newest scan with a stage when the summary claims nothing. An import the
  // destination cancelled gives way to a summary that claims the item's end.
  const ended = sentBack(item, globalStatus) || claimed && ['DELIVERED', 'WAITING_FOR_PICKUP'].includes(globalStatus);
  const newest = events[0] && !(ended && IMPORT_CANCELLED.has(codeOf(events[0]))) ? events[0].stage as Stage | undefined : undefined;
  let stage: Stage | undefined = newest
    ?? (claimed ? GLOBAL_STATUS_STAGE[globalStatus] : events.find((event) => event.stage)?.stage as Stage | undefined);
  // A shipment sent back reads "Delivered" once it reaches its sender again;
  // the summary is what says it came back.
  if (sentBack(item, globalStatus) && (!newest || stage === 'delivered')) {
    // A notice on the way back leaves it under way.
    stage = stage !== 'delivered' && events[0]?.provider_leg === 'return' ? 'exception' : 'returned';
  }
  if (stage === 'in_transit' && heldForPickup(events)) stage = 'ready_for_pickup';
  if (stage && STAGE_STATUS[stage]) status = STAGE_STATUS[stage]!;
  let lastStatusText: string;
  let lastUpdate: string | null;
  if (events[0]) {
    lastStatusText = events[0].description ?? 'Tracking update';
    lastUpdate = events[0].time ?? null;
  } else {
    lastStatusText = globalStatus;
    lastUpdate = withSeconds(text(item.lastUpdateTimestamp, 100)) || null;
  }
  const finished = stage === 'delivered' || stage === 'returned';
  const deliveredTimestamp = withSeconds(text(summary.deliveredTimestamp, 100));
  const deliveredAt = status === 'delivered'
    ? (/T\d{2}:\d{2}/.test(deliveredTimestamp) ? deliveredTimestamp : events[0]?.time ?? null)
    : null;
  const weight = weightKg(item);
  const dimensions = dimensionsText(item);
  const expected = finished ? null : swissPostExpectedDelivery(summary);
  const receiver = addressLines(item.recipientAddress);
  const point = pickupPoint(events, stage);
  const service = text(item.productName, 80) || text(record(item.product).description, 80);
  const international = comparableShipmentNumber(item.internationalMailpieceId);
  return {
    status,
    ...(stage ? { current_stage: stage } : {}),
    last_status_text: lastStatusText,
    last_update: lastUpdate,
    expected_delivery: expected?.to ?? null,
    ...(expected?.from ? { expected_delivery_from: expected.from } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(weight !== null ? { weight_kg: weight } : {}),
    ...(dimensions ? { dimensions_text: dimensions } : {}),
    ...(service ? { service_name: service } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(receiver ? { receiver_address: receiver } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...pickupDeadline(events, stage, summary),
    timezone: 'Europe/Zurich',
    global_status: globalStatus,
    canonical_tracking_number: comparableShipmentNumber(item.mailpieceId) || undefined,
    ...(/^[A-Z0-9]{4,40}$/.test(international) ? { international_tracking_number: international } : {}),
    // The summary without its events, as when their call fails; a provider may hold them.
    ...(events.length ? {} : { summary_only: true }),
    ...(truncated ? { history_truncated: true } : {}),
    events: events.slice(0, MAX_EVENTS_TO_RETURN),
  };
}

export class SwissPostTracker {
  readonly #fetcher: typeof fetch | undefined;
  readonly #hours = new PointDirectory(async ({ signal, timeoutMs }, id) => {
    const { bytes } = await fetchBounded(swissPostPointUrl(id), { signal, headers: { Accept: 'application/xml', 'User-Agent': userAgentOf(undefined) } },
      { provider: PROVIDER, timeoutMs, fetcher: this.#fetcher });
    return swissPostHours(decodeText(bytes), id);
  });

  constructor(options: SwissPostOptions = {}) {
    this.#fetcher = options.fetcher;
  }

  /**
   * A call of the lookup, sent once more if it fails to reach Swiss Post or hangs: the first gets
   * at most half of what is left, so the second fits in the rest.
   */
  #read(url: string, language: SwissPostLanguage, budget: LookupBudget): Promise<unknown> {
    const fetcher = this.#fetcher ?? fetch;
    return withNetworkRetry(budget, async (timeoutMs) => {
      const { bytes } = await swissPostReply(url, { headers: headers(language) }, budget.signal,
        Math.min(REQUEST_TIMEOUT_MS, timeoutMs, budget.remainingMs()), fetcher);
      return swissPostJson(bytes);
    });
  }

  /** The shipment, its scans worded in `language`. */
  async fetch(trackingNumber: string, context: TrackingContext = {}, language: SwissPostLanguage = 'en'): Promise<CarrierResult> {
    const budget = lookupBudget(context, DEFAULT_BUDGET_MS);
    const requested = comparableShipmentNumber(trackingNumber);
    const found = await this.#read(searchUrl(requested), language, budget);
    const items = isRecord(found) ? found.mailpieces : undefined;
    if (!Array.isArray(items) || !items.every(isRecord)) throw new SchemaError(PROVIDER, 'Swiss Post returned an invalid shipment response');
    if (items.length === 0) throw new NotFoundError(PROVIDER);
    const identified = items.filter((candidate) => comparableShipmentNumber(candidate.mailpieceId));
    if (identified.length === 0) throw new SchemaError(PROVIDER, 'Swiss Post did not return a shipment identifier');
    // The search answers an item's own number and the international number it was given abroad.
    const matches = identified.filter((candidate) => comparableShipmentNumber(candidate.mailpieceId) === requested
      || comparableShipmentNumber(candidate.internationalMailpieceId) === requested);
    if (matches.length === 0) throw new SchemaError(PROVIDER, 'Swiss Post returned a different shipment');
    // Swiss Post can file one parcel as several items under its number, as the counter's posting in one and
    // the sorting and the journey abroad in another. The item updated last is the shipment.
    const [item, ...others] = [...matches].sort((left, right) => updatedAt(right) - updatedAt(left));
    let detail = await this.#detail(item!, language, budget, true);
    if (!detail) return this.#withHours(parseSwissPostShipment(item!), budget, context.signal);
    const events = [...(detail.events as unknown[])];
    const seen = new Set(events.map((event) => JSON.stringify(event)));
    let records = 0;
    for (const other of others) {
      if (records === MAX_OTHER_RECORDS || ended(budget)) break;
      const gap = continuesExport(detail, events) ? SAME_EXPORT_GAP_MS : SAME_PARCEL_GAP_MS;
      if (!sameParcel(item!, other, firstScanAt(events, updatedAt(item!)) - gap)) continue;
      records += 1;
      const more = await this.#detail(other, language, budget, false);
      if (!more) continue;
      detail = completed(detail, more);
      for (const event of more.events as unknown[]) {
        const key = JSON.stringify(event);
        if (!seen.has(key)) events.push(event);
        seen.add(key);
      }
    }
    context.signal?.throwIfAborted();
    return this.#withHours(parseSwissPostShipment(detail, events), budget, context.signal);
  }

  /** The hours of the point a parcel waits at, when the location search lists it. */
  async #withHours(result: CarrierResult, budget: LookupBudget, signal: AbortSignal | undefined): Promise<CarrierResult> {
    let hours: PickupHours | null | undefined;
    await withPointAddress(result, { leftMs: budget.remainingMs(), signal }, async (point, request) => {
      const id = swissPostPointId(point);
      hours = id ? await this.#hours.read(request, id) : null;
      return null;
    });
    return hours ? { ...result, pickup_hours: hours } : result;
  }

  /**
   * An item with its scans, or null when it has no key or its call fails. The shipment's own call
   * ends the lookup when it fails for lack of time or its summary tells nothing, and a detail naming
   * another item is refused; another record of the parcel is only left out.
   */
  async #detail(item: JsonObject, language: SwissPostLanguage, budget: LookupBudget, shipment: boolean): Promise<JsonObject | null> {
    const key = text(item.mailpieceKey, 200);
    if (!key) return null;
    let detail: JsonObject | null = null;
    try {
      const payload = await this.#read(detailUrl(key), language, budget);
      if (isRecord(payload) && Array.isArray(payload.events)) detail = payload;
    } catch (error) {
      // The search's summary is still useful when the item's own call fails, unless it tells nothing.
      if (shipment && (ended(budget) || !summaryTells(item))) throw error;
      return null;
    }
    if (detail && comparableShipmentNumber(detail.mailpieceId) !== comparableShipmentNumber(item.mailpieceId)) {
      if (shipment) throw new SchemaError(PROVIDER, 'Swiss Post returned a different shipment');
      return null;
    }
    return detail;
  }
}

/** When the search says an item last changed, or never when it does not say. */
function updatedAt(item: JsonObject): number {
  return timestamp(text(item.lastUpdateTimestamp, 100));
}

/** The instant of the earliest scan, or `fallback` when none has one. */
function firstScanAt(events: readonly unknown[], fallback: number): number {
  const instants = events.map((event) => timestamp(text(record(event).timestamp, 100))).filter(Number.isFinite);
  return instants.length ? Math.min(...instants) : fallback;
}

/**
 * Whether another item under the number is a record of the same parcel: of the same type and
 * product, and last changed no earlier than `since`. An item that ended before that belongs to
 * an older parcel the number was given to before.
 */
function sameParcel(shipment: JsonObject, other: JsonObject, since: number): boolean {
  const kind = (item: JsonObject) => `${text(item.type, 20)}\u0000${text(record(item.product).code, 20)}`;
  return kind(other) === kind(shipment) && Number.isFinite(since) && updatedAt(other) >= since;
}

/** Whether an item sent abroad has the destination post's scans alone, so that its posting is in another record. */
function continuesExport(item: JsonObject, events: readonly unknown[]): boolean {
  return text(item.international, 20) === 'EXPORT' && events.length > 0
    && events.every((event) => DESTINATION_EVENTS.has(text(record(event).code, 20)));
}

/** The shipment's item with the measurements and the destination another record of the parcel gives and its own lacks. */
function completed(item: JsonObject, other: JsonObject): JsonObject {
  const own = Object.fromEntries(Object.entries(measured(item)).filter(([, value]) => measurement(value) !== null));
  return {
    ...item,
    physicalDimensions: { details: { ...measured(other), ...own } },
    ...(!destinationCountry(item) && destinationCountry(other)
      ? { recipientAddress: other.recipientAddress, exportTrackingUrl: other.exportTrackingUrl } : {}),
  };
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SwissPostTracker({ fetcher: environment.fetcher });
  return {
    id: 'swiss-post',
    steps: ['direct'],
    // Swiss Post words its scans in the reader's language when it has one, else in English.
    track: (input, context) => tracker.fetch(input.number, context, readerLanguage(input, SWISS_POST_LANGUAGES) ?? 'en'),
  };
};
