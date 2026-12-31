
import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { readerLanguage, recognizeFromLookup, type AdapterFactory, type KnownEstimate, type Recognition, type TrackingContext } from '../../core/adapter/index.js';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from '../../core/catalog/postcode.js';
import { readMondialRelayShopUrl } from '../../core/catalog/urls.js';
import { isValidMondialRelayBarcode } from '../../core/detection/index.js';
import { isMondialRelayBarcodeHead } from '../../core/detection/mondialRelay.js';
import { ChallengeError, InputRequiredError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { runSteps, singleFlight, takeTurn } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { firstOccurrence, isoTime, zonedTime, type ParsedTime } from '../../core/time/index.js';
import { cleanScalar, TRAWL_TRANSPORT_ALLOWANCE_MS, trawlBody, userAgentOf, type TrawlClient, type TrawlScrapeRequest, type TrawlScrapeResponse } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { MondialRelayAppClient } from './app.js';
import { pickupDeadline } from './deadline.js';
import { inpostSpainTrackingUrl, isInpostSpainNumber, readInpostSpain } from './inpostSpain.js';
import { relayHours } from './hours.js';
import { MONDIAL_RELAY_LANGUAGES, mondialRelayWorded } from './language.js';
import { mayHaveInpostLastMile, readInpostHub, withInpostLastMile } from './lastMile.js';
import {
  classifyScan, classifyStatus, closesHandover, headlineBehind, headlineStatus, isHandover, isNotice, milestoneNumberStatus, newestStaged, readHandovers, readWayBack, scanSite,
  scanWording,
} from './status.js';

// Protocol provenance (inspected 2026-08-30):
// https://www.mondialrelay.fr/versioned-assets/2nMAiuVI9Rv9J3kZacblPYCfCABwzS-qZ3m7eFBQn4A/Scripts/vue/tracking/js/app.js
// SHA-256: da73008ae548f51bfd27791969c6e53d809f080070cd2faa6779bb7850509f80
// The current official bundle reads the server-rendered `token` attribute from
// #tracking and sends it as RequestVerificationToken to GET /api/tracking.
// Mondial Relay's current CONNECT guide documents 8-, 10-, and 12-digit IDs:
// https://www.mondialrelay.fr/media/124728/fr-documentation-utilisateur-connect-v-12.pdf
const TRACKING_PAGE = 'https://www.mondialrelay.fr/suivi-de-colis/';
const TRACKING_API = 'https://www.mondialrelay.fr/api/tracking';
const MAX_DIRECT_BYTES = 2_000_000;
const MAX_TRAWL_BYTES = 10_000_000;
const DEFAULT_TIMEOUT_MS = 90_000;
/** The app answers in about a second; past this the website gets the rest of the budget. */
const DEFAULT_DIRECT_TIMEOUT_MS = 10_000;
/** The time kept for the app's answer when the website's estimate runs out. */
const APP_RESERVE_MS = 500;
/**
 * How long the website may take to add its estimate to the app's answer. It answers within a few
 * seconds, and a read that hangs would hold the app's answer, and every lookup queued behind it,
 * for the rest of the budget.
 */
const DEFAULT_ESTIMATE_TIMEOUT_MS = 15_000;
/** How long InPost's hub may take to add the last mile it delivers; it answers within a second. */
const HUB_TIMEOUT_MS = 5_000;
/**
 * How long a page's request token serves later lookups. The browser service replays the site's saved
 * session in each request and the token stays good with it: the tracking call alone takes about a
 * second, the page several more. A token the website no longer takes is dropped and the page loaded again.
 */
const TOKEN_REUSE_MS = 30 * 60_000;
/** How many waiting parcels' points are remembered. */
const MAX_POINTS = 500;
/** How long a point the website could not name yet is left before it is asked again. */
const POINT_RETRY_MS = 60 * 60_000;
/** The stages of a parcel on its way, whose app answer the website's estimate completes. */
const ON_THE_WAY = new Set(['accepted', 'in_transit', 'customs', 'out_for_delivery']);
const ZONE = 'Europe/Paris';
// A recipient postcode as the website gives it, in any country's format.
const POSTCODE = /^[A-Z0-9](?:[A-Z0-9 -]{0,8}[A-Z0-9])?$/i;
const CREDENTIAL_MESSAGE = 'Mondial Relay tracking requires a 26-digit label barcode or its first 14 digits, a 10- or 12-digit shipment '
  + 'number, an 8-digit shipment number with the recipient postcode, or an InPost Spain number (FV and eight digits)';
// Portugal's postcodes: four digits, then three. Mondial Relay holds them as 1234-567.
const PORTUGUESE_POSTCODE = /^(\d{4})[ -]?(\d{3})$/;
const PORTUGUESE_MESSAGE = 'Mondial Relay finds a parcel for Portugal only by its whole seven-digit postcode (1234-567)';
// The website's error for a shipment number it does not issue.
const INVALID_SHIPMENT = /^Le num[ée]ro d['’]exp[ée]dition est invalide\b/i;

interface MondialRelayCredential {
  shipment: string;
  /** The recipient's, as typed; empty when the number needs none. */
  postcode: string;
  canonicalShipment?: string;
  /** Read from a checksummed label barcode, which needs no postcode. */
  barcode?: true;
  /** The shop's brand from the link of an 8-digit shipment, which the website finds with it and no postcode. */
  brand?: string;
}

interface ParsedEvent {
  event: CarrierEvent;
  classified: ClassifiedStatus;
  timestamp: number;
  /** The relay or locker the scan names, as a pickup point, and its record. */
  relay: string;
  relayDetail: unknown;
  /** The network the scan links to, when another one made it. */
  partner: Partner | null;
}

type Partner = Required<Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'>>;

/**
 * The sites a scan made by another network links to: whose each is and the parameter with the
 * parcel's number there. Hermes also collects parcels in Germany for other countries, so its link
 * names the network that delivers only for a parcel to Germany.
 */
const PARTNER_SITES = new Map<string, { carrier: string; param: string; country?: string }>([
  ['mydeliveries.paack.app', { carrier: 'paack', param: 'tracking_number' }],
  ['tracking.hermesworld.com', { carrier: 'hermes-de', param: 'TrackID', country: 'DE' }],
]);

/** What the website tells beside the app's answer, whatever the parcel's stage. */
type WebsiteFacts = Partial<Pick<CarrierResult, 'destination_country' | 'delivery_carrier' | 'delivery_tracking_number'>>;

const websiteFacts = (website: CarrierResult | null): WebsiteFacts => website ? {
  ...(website.destination_country ? { destination_country: website.destination_country } : {}),
  ...(website.delivery_carrier ? { delivery_carrier: website.delivery_carrier } : {}),
  ...(website.delivery_tracking_number ? { delivery_tracking_number: website.delivery_tracking_number } : {}),
} : {};

/** Strip the markup Mondial Relay embeds in its labels, entities included. */
function plainText(value: unknown, limit = 500): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const raw = String(value).slice(0, Math.max(limit * 10, 5_000));
  return cleanScalar(load(raw).text(), limit);
}

function plausibleFrenchPostcode(value: string): boolean {
  return /^(?:0[1-9]|[1-8]\d|9[0-5]|97|98)\d{3}$/.test(value);
}

/**
 * The postcode as Mondial Relay holds it. A Portuguese one has seven digits and
 * is held as 1234-567: the website matches it only in that form, and neither
 * source matches its first four digits alone, so those are asked again. No other
 * country the network serves has seven-digit postcodes, so seven digits given
 * without a country are read as Portuguese too. Any other postcode goes as typed.
 */
function heldPostcode(postcode: string, country: string): string {
  if (country && country !== 'PT') return postcode;
  const portuguese = PORTUGUESE_POSTCODE.exec(postcode);
  if (portuguese) return `${portuguese[1]}-${portuguese[2]}`;
  if (country === 'PT' && /^\d{4}$/.test(postcode)) {
    throw new InputRequiredError('Mondial Relay', 'the recipient postcode', PORTUGUESE_MESSAGE, { reason: 'postcode_incomplete' });
  }
  return postcode;
}

/**
 * The shipment and the postcode Mondial Relay is asked with. The postcode is
 * compared with the recipient's, in any country's format: the country sent
 * alongside only picks the reply's language. `postcodeCountry` is the country
 * the postcode is from, when the caller knows it. Only an 8-digit shipment
 * needs it; the 10- and 12-digit forms carry the brand and are found without
 * one, so a postcode typed for them is not sent. `brand` is the shop's, from the
 * parcel's link (`readMondialRelayShopUrl`): with it an 8-digit shipment needs none
 * either, and a postcode only serves the app.
 */
export function normalizeMondialRelayCredential(
  rawShipment: string,
  rawPostcode = '',
  postcodeCountry = '',
  brand = '',
): MondialRelayCredential {
  let shipment = rawShipment.trim().replace(/[\s.-]/g, '');
  let postcode = deliveryPostcodeText(rawPostcode);
  if (/^\d{26}$/.test(shipment)) {
    if (!isValidMondialRelayBarcode(shipment) || (postcode && !DELIVERY_POSTCODE.test(postcode))) {
      throw new InvalidInputError('Mondial Relay', 'Invalid Mondial Relay barcode or postcode');
    }
    // The public alias carries brand/shipment/parcel sequence, not a postcode.
    return { shipment: shipment.slice(0, 12), postcode, canonicalShipment: shipment.slice(2, 10), barcode: true };
  }
  if (/^\d{14}$/.test(shipment)) {
    // The barcode's head, without its key, as a notice can print it: the
    // 12-digit form and the parcel count. Its sequence runs to that count.
    if (!isMondialRelayBarcodeHead(shipment)) throw new InvalidInputError('Mondial Relay', CREDENTIAL_MESSAGE);
    return { shipment: shipment.slice(0, 12), postcode: '', canonicalShipment: shipment.slice(2, 10) };
  }
  if (!postcode && /^(?:\d{13}|\d{15}|\d{17})$/.test(shipment)) {
    // A French label prints the shipment followed by the 5-digit postcode.
    if (!plausibleFrenchPostcode(shipment.slice(-5))) throw new InvalidInputError('Mondial Relay', CREDENTIAL_MESSAGE);
    postcode = shipment.slice(-5);
    shipment = shipment.slice(0, -5);
  }
  if (!/^(?:\d{8}|\d{10}|\d{12})$/.test(shipment)) throw new InvalidInputError('Mondial Relay', CREDENTIAL_MESSAGE);
  const country = postcodeCountry.trim().toUpperCase();
  if (shipment.length === 8 && brand) {
    const usable = DELIVERY_POSTCODE.test(postcode) && !(country === 'PT' && /^\d{4}$/.test(postcode));
    return { shipment, postcode: usable ? heldPostcode(postcode, country) : '', brand };
  }
  if (shipment.length === 8 && !DELIVERY_POSTCODE.test(postcode)) {
    // A well-shaped number without a usable postcode is a missing credential.
    throw new InputRequiredError('Mondial Relay', 'the recipient postcode', CREDENTIAL_MESSAGE);
  }
  // The longer forms put the 2-digit brand before the 8-digit shipment (the
  // 12-digit one adds the parcel sequence), and the API echoes the shipment.
  return shipment.length > 8
    ? { shipment, postcode: '', canonicalShipment: shipment.slice(2, 10) }
    : { shipment, postcode: heldPostcode(postcode, country) };
}

/** A number as InPost Spain's page is asked it, when it is one of InPost Spain's own. */
function inpostSpainNumber(rawShipment: string): string | null {
  const number = typeof rawShipment === 'string' && rawShipment.length <= 64 ? rawShipment.trim().replace(/[\s.-]/g, '').toUpperCase() : '';
  return isInpostSpainNumber(number) ? number : null;
}

export function mondialRelayTrackingUrl(rawShipment: string, rawPostcode = ''): string {
  const inpost = inpostSpainNumber(rawShipment);
  if (inpost) return inpostSpainTrackingUrl(inpost);
  const credential = normalizeMondialRelayCredential(rawShipment, rawPostcode);
  const url = new URL(TRACKING_PAGE);
  url.searchParams.set('numeroExpedition', credential.shipment);
  return url.toString();
}

function trackingApiUrl(credential: MondialRelayCredential): string {
  const url = new URL(TRACKING_API);
  url.searchParams.set('shipment', credential.shipment);
  // The brand finds the shipment by itself, so a mistyped postcode beside it hides nothing.
  url.searchParams.set('postcode', credential.brand ? '' : credential.postcode);
  url.searchParams.set('brand', credential.brand ?? '');
  // Only the reply's language: the postcode matches whatever country it is from.
  // The status and event parsers read French.
  url.searchParams.set('codePays', 'fr');
  return url.toString();
}

function verificationToken(html: string): string {
  const $ = load(html);
  const token = cleanScalar($('#tracking').first().attr('token'), 4_096);
  if (!/^[A-Za-z0-9:_-]{20,4096}$/.test(token)) {
    throw new ChallengeError('Mondial Relay', 'Mondial Relay did not issue a request token');
  }
  return token;
}

/**
 * An event timestamp. Mondial Relay sends offset-less Paris wall-clock time in
 * several shapes; a bare calendar day is kept as a day, because stamping
 * midnight on it would invent a precision the provider did not give.
 */
function eventTime(value: unknown): ParsedTime | null {
  const raw = cleanScalar(value, 64);
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const day = isoTime(raw, ZONE);
    return day ? { iso: raw, timestamp: day.timestamp } : null;
  }
  return isoTime(raw, ZONE)
    ?? zonedTime(raw, 'dd/MM/yyyy HH:mm:ss', ZONE)
    ?? zonedTime(raw, 'dd/MM/yyyy HH:mm', ZONE)
    ?? zonedTime(raw, 'dd/MM/yyyy', ZONE);
}

/**
 * The delivery estimate, reduced to its calendar day. None of the core time
 * policies fits: they all return an instant, and the estimate is read in Paris
 * even when it carries an offset, as the provider sends it offset-less.
 */
function expectedDelivery(value: unknown): string | null {
  const raw = cleanScalar(value, 64);
  if (!raw || raw.startsWith('0001-01-01')) return null;
  const date = firstOccurrence(DateTime.fromISO(raw, { zone: ZONE }));
  return date.isValid ? date.toISODate() : null;
}

/**
 * The caller's estimate, kept in place of the website's: its day is after today in Paris and the
 * app's answer shows no scan newer than the caller's, so the website's estimate would be the same
 * one. A day that has come, or a newer scan, asks the website again.
 */
function keptEstimate(known: KnownEstimate | undefined, result: CarrierResult, now: number): string | null {
  if (!known || !/^\d{4}-\d{2}-\d{2}$/.test(known.expectedDelivery)) return null;
  const day = firstOccurrence(DateTime.fromISO(known.expectedDelivery, { zone: ZONE })).toISODate();
  const today = DateTime.fromMillis(now, { zone: ZONE }).toISODate();
  if (day !== known.expectedDelivery || !today || day <= today) return null;
  const newest = result.last_update ? Date.parse(result.last_update) : Number.NaN;
  const seen = known.lastUpdate ? Date.parse(known.lastUpdate) : Number.NaN;
  return Number.isNaN(newest) || newest <= seen ? day : null;
}

/**
 * A relay or locker record, `DetailPointRelais`: its name, then its street and
 * town on their own lines when it gives them. Its contacts, services and
 * coordinates are not read; its opening hours are in `relayHours`.
 */
function relayPoint(detail: unknown): string {
  if (!isRecord(detail) || !isRecord(detail.Adresse)) return '';
  const address = detail.Adresse;
  const name = plainText(address.Libelle, 120);
  if (!/\p{L}/u.test(name)) return '';
  const streets = [address.AdresseLigne1, address.AdresseLigne2].map((line) => plainText(line, 120)).filter(Boolean);
  const city = plainText(address.Ville, 80);
  return streets.length && city
    ? [name, ...streets, [plainText(address.CodePostal, 16), city].filter(Boolean).join(' ')].join('\n')
    : name;
}

/** The network that made a scan and its number for the parcel, from the scan's link; the link's postcode is left there. */
function scanPartner(details: unknown, destination: string): Partner | null {
  const link = isRecord(details) ? cleanScalar(details.UrlSuiviColisPartenaire, 1_000) : '';
  if (!link || !URL.canParse(link)) return null;
  const { hostname, searchParams } = new URL(link);
  const site = PARTNER_SITES.get(hostname);
  const number = site ? (searchParams.get(site.param) ?? '').trim().toUpperCase() : '';
  if (!site || (site.country && site.country !== destination) || !/^[A-Z0-9]{8,40}$/.test(number)) return null;
  return { delivery_carrier: site.carrier, delivery_tracking_number: number };
}

/** The instants of the reached milestones whose label reads out for delivery. */
function outForDeliveryInstants(expedition: JsonObject): Set<number> {
  const instants = new Set<number>();
  if (!isRecord(expedition.SuiviParEtapes)) return instants;
  for (const raw of Object.values(expedition.SuiviParEtapes)) {
    if (!isRecord(raw) || !isRecord(raw.Evenement)) continue;
    const time = eventTime(raw.Evenement.Date);
    if (time && classifyStatus(plainText(raw.Libelle)).stage === 'out_for_delivery') instants.add(time.timestamp);
  }
  return instants;
}

function parseEvents(expedition: JsonObject): ParsedEvent[] {
  if (!Array.isArray(expedition.Evenements)) return [];
  const parsed: ParsedEvent[] = [];
  const seen = new Set<string>();
  const outForDelivery = outForDeliveryInstants(expedition);
  expedition.Evenements.forEach((rawEvent) => {
    if (!isRecord(rawEvent)) return;
    const time = eventTime(rawEvent.Date);
    const description = scanWording(plainText(rawEvent.Libelle));
    if (!time || !description) return;
    const identity = JSON.stringify([time.iso, description]);
    if (seen.has(identity)) return;
    seen.add(identity);
    const classified = classifyScan(description, time.timestamp, outForDelivery);
    parsed.push({
      event: {
        time: time.iso,
        location: scanSite(description),
        description,
        // A notice about the parcel moves nothing.
        ...(isNotice(description) ? {} : { stage: classified.stage }),
      },
      classified,
      timestamp: time.timestamp,
      relay: relayPoint(rawEvent.DetailPointRelais),
      relayDetail: rawEvent.DetailPointRelais,
      partner: scanPartner(rawEvent.InformationsPartenaire, cleanScalar(expedition.DeliveryCountryParcel, 8)),
    });
  });
  if (listsNewestFirst(parsed.map(({ event }) => event)) === false) parsed.reverse();
  parsed.sort((left, right) => right.timestamp - left.timestamp);
  readHandovers(parsed);
  return parsed.slice(0, 100);
}

function milestoneStatus(expedition: JsonObject): ClassifiedStatus | null {
  if (!isRecord(expedition.SuiviParEtapes)) return null;
  const reached: Array<{ number: number; status: ClassifiedStatus }> = [];
  for (const raw of Object.values(expedition.SuiviParEtapes)) {
    if (!isRecord(raw) || !isRecord(raw.Evenement) || !cleanScalar(raw.Evenement.Date, 64)) continue;
    const number = Number(raw.Numero);
    const classified = classifyStatus(plainText(raw.Libelle));
    if (Number.isFinite(number)) reached.push({ number, status: classified });
  }
  reached.sort((left, right) => right.number - left.number);
  const latest = reached[0];
  if (!latest) return null;
  if (latest.status.status !== 'unknown') return latest.status;
  return milestoneNumberStatus(latest.number);
}

export function parseMondialRelayTrackingResponse(
  payload: unknown,
  rawShipment: string,
  rawPostcode = '',
): CarrierResult {
  return parseTrackingResponse(payload, normalizeMondialRelayCredential(rawShipment, rawPostcode));
}

function parseTrackingResponse(payload: unknown, credential: MondialRelayCredential, readAt = new Date()): CarrierResult {
  if (!isRecord(payload)) throw new SchemaError('Mondial Relay');
  if (!isRecord(payload.Expedition)) {
    const statuses = Array.isArray(payload.status) ? payload.status.filter(isRecord) : [];
    const warning = statuses.some((entry) => cleanScalar(entry.state, 32) === 'warn');
    // The provider echoes the query in that warning; only the fact is kept.
    if (warning || Array.isArray(payload.FiltresRecherche)) throw new NotFoundError('Mondial Relay');
    if (statuses.some((entry) => cleanScalar(entry.state, 32) === 'error' && INVALID_SHIPMENT.test(plainText(entry.message)))) {
      throw new InvalidInputError('Mondial Relay', 'Mondial Relay says the shipment number is invalid', { reason: 'wrong_number' });
    }
    throw new SchemaError('Mondial Relay', 'Mondial Relay returned incomplete tracking details');
  }

  const expedition = payload.Expedition;
  const echoed = cleanScalar(expedition.Numero, 32).replace(/\s/g, '');
  // A shipment sent as a JSON number has lost its leading zeroes.
  const returnedShipment = typeof expedition.Numero === 'number' && /^\d{1,7}$/.test(echoed) ? echoed.padStart(8, '0') : echoed;
  if (!/^(?:\d{8}|\d{10}|\d{12})$/.test(returnedShipment)) {
    throw new SchemaError('Mondial Relay', 'Mondial Relay returned an invalid shipment number');
  }
  if (returnedShipment !== credential.shipment && returnedShipment !== credential.canonicalShipment) {
    throw new SchemaError('Mondial Relay', 'Mondial Relay returned a different shipment');
  }

  const parsedEvents = parseEvents(expedition);
  const events = parsedEvents.map(({ event }) => event);
  const contextual = plainText(expedition.SuiviContextuel);
  const back = readWayBack(parsedEvents);
  const scans = parsedEvents.filter(({ event }) => event.stage).map(({ classified }) => classified);
  // A hand-over's own words would say delivered: the scan before it names the move.
  const statusText = (closesHandover(contextual, scans) ? '' : headlineBehind(contextual, scans, back) ? newestStaged(parsedEvents) : contextual)
    || parsedEvents.find(({ classified }) => !isHandover(classified))?.event.description || 'Tracking information received';
  const headline = headlineStatus(statusText, scans, back);
  const current = headline.status !== 'unknown'
    ? headline
    : parsedEvents.find((event) => event.classified.status !== 'unknown')?.classified
      ?? milestoneStatus(expedition);
  const status = current?.status ?? 'unknown';
  // The scans since the parcel reached its pickup point, newest first: its
  // arrival there and the locker countdown, which names no relay. Drop-off and
  // collection scans name a relay too, so only one named among these counts.
  const stay = current?.stage === 'ready_for_pickup' ? parsedEvents : [];
  const arrived = stay.findIndex((event) => event.event.stage !== 'ready_for_pickup');
  const pickup = stay.slice(0, arrived < 0 ? undefined : arrived).find((event) => event.relay);
  const hours = pickup ? relayHours(pickup.relayDetail, readAt) : null;
  const deadline = current?.stage === 'ready_for_pickup' ? pickupDeadline(events) : null;
  const deliveredAt = status === 'delivered' ? events.find((event) => event.stage === 'delivered')?.time : undefined;
  const destination = cleanScalar(expedition.DeliveryCountryParcel, 8);
  // The recipient a scan names, and their postcode.
  const recipient = (Array.isArray(expedition.Evenements) ? expedition.Evenements : [])
    .map((raw) => (isRecord(raw) ? plainText(raw.Destinataire, 200) : '')).find(Boolean);
  const postcode = plainText(expedition.DestinataireCodePostal, 16);

  return {
    status,
    // The status vocabulary has no pickup value; without the stage the sync
    // would re-read the headline and fall back to "out for delivery".
    ...(current ? { current_stage: current.stage } : {}),
    last_status_text: statusText,
    last_update: events[0]?.time ?? null,
    expected_delivery: ['delivered', 'exception'].includes(status) || current?.stage === 'ready_for_pickup'
      ? null
      : expectedDelivery(expedition.EstimatedDeliveryDate),
    ...(pickup ? { pickup_point: pickup.relay } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...(deadline ? { pickup_deadline: deadline } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    // The network that made the newest scan has the parcel; one that only made earlier scans brought it.
    ...parsedEvents[0]?.partner,
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(POSTCODE.test(postcode) ? { receiver_address: postcode } : {}),
    timezone: ZONE,
    events,
    source: 'mondial_relay_public_web',
  };
}

/**
 * The page the browser actually loaded. Mondial Relay's Vue app replaces the
 * `#tracking` root as soon as it boots, so the captured response body carries
 * the server-rendered token that the rendered HTML no longer has.
 */
function originalTrawlPage(response: TrawlScrapeResponse): string {
  const body = trawlBody(response.raw, MAX_DIRECT_BYTES);
  return body.includes('id="tracking"') || body.includes("id='tracking'") ? body : response.html;
}

function trawlJson(response: TrawlScrapeResponse): unknown {
  const candidates = [trawlBody(response.raw, MAX_DIRECT_BYTES)];
  const $ = load(response.html);
  candidates.push($('pre').first().text(), $('body').text(), response.html);
  for (const candidate of candidates) {
    const cleaned = candidate.trim().replace(/^\uFEFF/, '');
    if (!cleaned) continue;
    try {
      return JSON.parse(cleaned);
    } catch {
      // Try the next representation. Browser navigations wrap JSON in a <pre>.
    }
  }
  throw new SchemaError('Mondial Relay', 'Mondial Relay browser fallback returned invalid tracking data');
}

function assertTrawlTarget(response: TrawlScrapeResponse, expectedUrl: string): void {
  const returned = cleanScalar(response.url, 2_048);
  if (!returned) return;
  let actual: URL;
  let expected: URL;
  try {
    actual = new URL(returned);
    expected = new URL(expectedUrl);
  } catch (error) {
    throw new SchemaError('Mondial Relay', 'Mondial Relay browser fallback returned an invalid URL', { cause: error });
  }
  if (actual.origin !== expected.origin
    || actual.pathname !== expected.pathname
    || actual.searchParams.get('shipment') !== expected.searchParams.get('shipment')
    || actual.searchParams.get('postcode') !== expected.searchParams.get('postcode')
    || actual.searchParams.get('brand') !== expected.searchParams.get('brand')) {
    throw new SchemaError('Mondial Relay', 'Mondial Relay browser fallback returned a different shipment');
  }
}

export interface MondialRelayTrackerOptions {
  timeoutMs?: number;
  /** How long the app step may take before the website is tried. */
  directTimeoutMs?: number;
  /** How long the website may take to add its estimate to the app's answer. */
  estimateTimeoutMs?: number;
  /** The browser service, or null when none is configured. */
  trawl?: TrawlClient | null;
  /** An InPost account's refresh token for the app step; without one the website answers alone. */
  appRefreshToken?: string;
  /** Test seam for the app step; built from `appRefreshToken` when absent. */
  app?: MondialRelayAppClient | null;
  fetcher?: typeof fetch;
  userAgent?: string;
  recorder?: StepRecorder;
  /** Test seam: the current time, in epoch milliseconds. */
  now?: () => number;
}

export class MondialRelayTracker {
  readonly timeoutMs: number;
  readonly directTimeoutMs: number;
  readonly estimateTimeoutMs: number;
  readonly #trawl: TrawlClient | null;
  readonly #app: MondialRelayAppClient | null;
  readonly #fetcher: typeof fetch | undefined;
  readonly #userAgent: string | undefined;
  readonly #recorder: StepRecorder;
  readonly #now: () => number;
  readonly #serialize = singleFlight();
  /** The page's request token and when it was read, for the lookups after it. */
  #token: { value: string; at: number } | undefined;
  /**
   * The points the website named for parcels that wait at one, by shipment and the scan before their arrival; empty when
   * it shows the parcel waiting and names none. One it could not tell yet is asked again after `until`.
   */
  readonly #points = new Map<string, { point: Pick<CarrierResult, 'pickup_point' | 'pickup_hours'>; facts: WebsiteFacts; until: number }>();

  constructor(options: MondialRelayTrackerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.directTimeoutMs = Math.max(1_000, Math.min(
      this.timeoutMs,
      options.directTimeoutMs ?? DEFAULT_DIRECT_TIMEOUT_MS,
    ));
    this.estimateTimeoutMs = Math.max(1, Math.min(this.timeoutMs, options.estimateTimeoutMs ?? DEFAULT_ESTIMATE_TIMEOUT_MS));
    this.#trawl = options.trawl ?? null;
    this.#app = options.app !== undefined ? options.app : options.appRefreshToken?.trim()
      // The client keeps its HTTP/1.1 transport under any fetcher: the backend's bot screen
      // refuses a fetch that offers HTTP/2, as a host's proxy-routing fetcher does.
      ? new MondialRelayAppClient({ refreshToken: options.appRefreshToken, userAgent: options.userAgent })
      : null;
    this.#fetcher = options.fetcher;
    this.#userAgent = options.userAgent;
    this.#recorder = options.recorder ?? NOOP_RECORDER;
    this.#now = options.now ?? Date.now;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('Mondial Relay timeout must be positive');
    }
  }

  async fetch(rawShipment: string, rawPostcode = '', context: TrackingContext = {}, postcodeCountry = '', link = ''): Promise<CarrierResult> {
    // InPost Spain's own numbers are tracked on its page alone, with no browser or account.
    const inpost = inpostSpainNumber(rawShipment);
    if (inpost) return this.#inpostSpain(inpost, context);
    // One lookup at a time: the page token and the API call have to stay on the
    // same solved browser identity, and the app's access token is renewed once.
    // A number or postcode it cannot take is refused before the lookup waits for its turn.
    const credential = normalizeMondialRelayCredential(rawShipment, rawPostcode, postcodeCountry, readMondialRelayShopUrl(link, rawShipment)?.brand);
    return takeTurn(this.#serialize, 'Mondial Relay', context, (left) => this.#lookup(credential, left));
  }

  /**
   * InPost Spain's numbers are recognized on its page, and ten digits, a brand and a shipment, in the
   * app, which finds them without a postcode. Any other number needs a postcode or the website's
   * browser, and so do ten digits without the app's account: they are unknown without a request.
   */
  recognize(rawShipment: string, context: TrackingContext = {}): Promise<Recognition> {
    const inpost = inpostSpainNumber(rawShipment);
    if (inpost) return recognizeFromLookup(() => this.#inpostSpain(inpost, context));
    const app = this.#app;
    const shipment = rawShipment.replace(/[\s.-]/g, '');
    return recognizeFromLookup(() => takeTurn(this.#serialize, 'Mondial Relay', context, (left) => runSteps({
      carrier: 'mondial-relay', budgetMs: left.budgetMs ?? this.directTimeoutMs, signal: left.signal, recorder: this.#recorder,
    }, [{
      id: 'app',
      run: ({ signal, remainingMs }) => app!.track({ shipment, postcode: '' }, { signal, timeoutMs: Math.min(remainingMs, this.directTimeoutMs) }),
    }])), () => app !== null && /^\d{10}$/.test(shipment));
  }

  async #lookup(credential: MondialRelayCredential, context: TrackingContext): Promise<CarrierResult> {
    // Cloudflare blocks every non-browser client of the website with an HTTP
    // 403 WAF block (verified from multiple networks, 2026-09-10). The app's
    // backend answers plain HTTP, but only for a signed-in account.
    // The app finds an 8-digit shipment only with its postcode, whatever the brand.
    const app = credential.brand && !credential.postcode ? null : this.#app;
    const trawl = this.#trawl;
    if (this.#app && !app && !trawl) throw new InputRequiredError('Mondial Relay', 'the recipient postcode', CREDENTIAL_MESSAGE);
    if (!app && !trawl) {
      throw new ChallengeError(
        'Mondial Relay',
        'Mondial Relay challenged direct tracking; configure FLARESOLVERR_URL for browser fallback',
      );
    }
    // Without a caller's budget the lookup leaves the service its own time and
    // the request the allowance to bring the answer back.
    const budgetMs = context.budgetMs ?? this.timeoutMs + TRAWL_TRANSPORT_ALLOWANCE_MS;
    const deadline = performance.now() + budgetMs;
    const result = await runSteps<CarrierResult>({
      carrier: 'mondial-relay', budgetMs, signal: context.signal,
      recorder: this.#recorder,
    }, [
      {
        id: 'app',
        enabled: app !== null,
        run: async ({ remainingMs, signal }) => {
          const deadline = performance.now() + remainingMs;
          // The app filters on the recipient postcode only; a label barcode is its own proof.
          const query = { shipment: credential.shipment, postcode: credential.barcode ? '' : credential.postcode };
          const result = this.#link(await app!.track(query, { signal, timeoutMs: Math.min(remainingMs, this.directTimeoutMs) }),
            credential, 'mobile-app-response');
          // The app does not name the point of most parcels that wait at one, and the website does: its
          // answer adds the point to the app's, read once for each arrival.
          const waiting = result.current_stage === 'ready_for_pickup' && !result.pickup_point;
          const arrival = `${credential.canonicalShipment || credential.shipment} ${result.events?.find((event) => event.stage !== 'ready_for_pickup')?.time ?? ''}`;
          const known = waiting ? this.#points.get(arrival) : undefined;
          if (known && known.until > this.#now()) return { ...result, ...known.facts, ...known.point };
          if (!trawl || !(waiting || ON_THE_WAY.has(String(result.current_stage)))) return result;
          // The caller's estimate stands while its day is ahead and the app shows no newer scan.
          const kept = waiting ? null : keptEstimate(context.knownEstimate, result, this.#now());
          if (kept) return { ...result, expected_delivery: kept };
          // The app gives no delivery estimate and the website does: for a parcel on its way, its
          // answer adds the estimate to the app's, which stands without it, with the destination and
          // the network that has the parcel. The browser service
          // stops at the estimate's deadline, and the request is dropped there rather than waiting
          // for its transport allowance.
          const estimateDeadline = Math.min(deadline - APP_RESERVE_MS, performance.now() + this.estimateTimeoutMs);
          const estimateSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.floor(estimateDeadline - performance.now())))]);
          const website = await this.#trawlResult(trawl, credential, estimateDeadline, estimateSignal).catch(() => {
            context.signal?.throwIfAborted();
            return null;
          });
          if (waiting) {
            const shown = website?.current_stage === 'ready_for_pickup';
            const point = shown && website.pickup_point
              ? { pickup_point: website.pickup_point, ...(website.pickup_hours ? { pickup_hours: website.pickup_hours } : {}) } : {};
            this.#points.delete(arrival);
            if (this.#points.size >= MAX_POINTS) this.#points.delete(this.#points.keys().next().value!);
            const facts = websiteFacts(website);
            this.#points.set(arrival, { point, facts, until: shown ? Infinity : this.#now() + POINT_RETRY_MS });
            return { ...result, ...facts, ...point };
          }
          const told = { ...result, ...websiteFacts(website) };
          const latestDay = expectedDelivery(result.last_update ?? result.last_update_local);
          const estimate = website?.expected_delivery;
          return estimate && (!latestDay || estimate >= latestDay) ? { ...told, expected_delivery: estimate } : told;
        },
      },
      {
        id: 'trawl',
        enabled: trawl !== null,
        // The website is a separate service: no failure of the app settles the lookup.
        recovers: () => true,
        run: ({ remainingMs, signal }) => this.#trawlResult(trawl!, credential, performance.now() + remainingMs, signal),
      },
    ]);
    return this.#lastMile(result, credential, deadline, context.signal);
  }

  /**
   * A parcel another network delivers, as InPost's does in Italy, gains from InPost's hub the scans
   * Mondial Relay's sources stop short of. The hub is asked by the label's first twelve digits, for a
   * parcel neither delivered nor returned and not bound for Mondial Relay's own last mile. A hub that
   * fails, hangs or does not know the parcel leaves Mondial Relay's answer as it is.
   */
  async #lastMile(result: CarrierResult, credential: MondialRelayCredential, deadline: number, signal?: AbortSignal): Promise<CarrierResult> {
    const timeoutMs = Math.floor(Math.min(HUB_TIMEOUT_MS, deadline - performance.now()));
    if (credential.shipment.length !== 12 || !mayHaveInpostLastMile(result) || timeoutMs < 500) return result;
    const hubSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    const hub = await readInpostHub(credential.shipment, {
      signal: hubSignal, timeoutMs, userAgent: userAgentOf(this.#userAgent), ...(this.#fetcher ? { fetcher: this.#fetcher } : {}),
    }).catch(() => {
      signal?.throwIfAborted();
      return null;
    });
    return hub ? withInpostLastMile(result, hub) : result;
  }

  #inpostSpain(number: string, context: TrackingContext): Promise<CarrierResult> {
    const read = (signal: AbortSignal, timeoutMs: number) => readInpostSpain(number, { signal, timeoutMs, fetcher: this.#fetcher, userAgent: this.#userAgent });
    // A read that fails to reach the site, or hangs, gets one more: the first gets half of the budget.
    return runSteps({ carrier: 'mondial-relay', budgetMs: context.budgetMs ?? 15_000, signal: context.signal, recorder: this.#recorder }, [
      { id: 'inpost-es', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }

  async #trawlResult(
    trawl: TrawlClient,
    credential: MondialRelayCredential,
    deadline: number,
    signal: AbortSignal,
  ): Promise<CarrierResult> {
    const kept = this.#token && this.#now() - this.#token.at < TOKEN_REUSE_MS ? this.#token.value : undefined;
    if (kept) {
      try {
        return await this.#tracked(trawl, credential, kept, deadline, signal);
      } catch {
        // Only a parcel the website shows is taken on a kept token: a refusal, an error or a reply
        // without the parcel is asked again on the token of a freshly loaded page.
        signal.throwIfAborted();
        this.#token = undefined;
      }
    }
    const bootstrap = await this.#scrape(trawl, { url: TRACKING_PAGE }, deadline, signal);
    const token = verificationToken(originalTrawlPage(bootstrap));
    this.#token = { value: token, at: this.#now() };
    return this.#tracked(trawl, credential, token, deadline, signal);
  }

  /** The website's tracking call on a page's request token. */
  async #tracked(
    trawl: TrawlClient,
    credential: MondialRelayCredential,
    token: string,
    deadline: number,
    signal: AbortSignal,
  ): Promise<CarrierResult> {
    const apiUrl = trackingApiUrl(credential);
    const tracked = await this.#scrape(trawl, {
      url: apiUrl,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'fr-FR,fr;q=0.9',
        Referer: TRACKING_PAGE,
        RequestVerificationToken: token,
      },
    }, deadline, signal);
    assertTrawlTarget(tracked, apiUrl);
    return this.#finish(trawlJson(tracked), credential, 'browser-session-response');
  }

  /** One browser request, given what is left of the lookup budget up to the tracker's own timeout. */
  #scrape(
    trawl: TrawlClient,
    request: TrawlScrapeRequest,
    deadline: number,
    signal: AbortSignal,
  ): Promise<TrawlScrapeResponse> {
    const timeoutMs = Math.max(1, Math.floor(Math.min(this.timeoutMs, deadline - performance.now())));
    return trawl.scrape({ skipHttp: true, maxTier: 3, maxTimeout: timeoutMs, responseBody: 'raw', ...request }, {
      provider: 'TRAWL while fetching Mondial Relay',
      timeoutMs,
      maxBytes: MAX_TRAWL_BYTES,
      fetcher: this.#fetcher,
      signal,
    });
  }

  #finish(
    payload: unknown,
    credential: MondialRelayCredential,
    trackingSource: string,
  ): CarrierResult {
    return this.#link(parseTrackingResponse(payload, credential, new Date(this.#now())), credential, trackingSource);
  }

  #link(result: CarrierResult, credential: MondialRelayCredential, trackingSource: string): CarrierResult {
    const url = new URL(TRACKING_PAGE);
    url.searchParams.set('numeroExpedition', credential.shipment);
    result.tracking_url = url.toString();
    result.tracking_source = trackingSource;
    return result;
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new MondialRelayTracker({
    fetcher: environment.fetcher,
    userAgent: environment.userAgent,
    trawl: environment.trawl,
    appRefreshToken: environment.env.MONDIAL_RELAY_REFRESH_TOKEN,
    recorder: environment.recorder,
  });
  return {
    id: 'mondial-relay', recordsSteps: true,
    // Cloudflare refuses every non-browser client of the website; the app step needs an account.
    // InPost Spain's own numbers are read from its page, retried once when it cannot be reached.
    steps: ['app', 'trawl', 'inpost-es', 'retry'],
    // Asked in French, which the parser reads; the website's Spanish and Portuguese word each scan
    // for a reader of either (`mondialRelayWorded`).
    track: async (input, context) => mondialRelayWorded(
      await tracker.fetch(input.number, input.postcode ?? '', context, input.postcodeCountry ?? '', input.trackingUrl ?? ''),
      readerLanguage(input, MONDIAL_RELAY_LANGUAGES),
    ),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
