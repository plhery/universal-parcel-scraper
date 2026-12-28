import { TRACK_YOUR_PARCEL_PAGE } from '../../carriers/maersk-ecommerce/number.js';
import { planzerShipmentNumber } from '../../carriers/planzer/number.js';
import { normalizeTrackingNumber } from '../detection/index.js';
import { linkRulesForHost, numberFromRule, queryParam } from '../detection/parse.js';
import { AMAZON_STORE_COUNTRIES } from './amazon.js';
import { houseNumberText } from './houseNumber.js';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from './postcode.js';
import type { CarrierUrlStandIn } from './types.js';

const PLANZER_SHARED_HOST = 'trackandtrace.planzergroup.com';
const PLANZER_SHARED_PATH = /^\/shared\/sendungen\/([^/]+)\/?$/;
const PLANZER_ACCESS_KEY = /^[A-Za-z0-9_-]{32,256}$/;
const DACHSER_HOST = 'customeriberia.dachser.com';
const DACHSER_PAGE_PATH = '/customerarea/utilidades/seguimiento-publico/detalle';
const INSTABOX_PATH = /^\/[a-z]{2}(?:-[A-Z]{2})?\/([A-Z0-9]{4,40})(?:\/locker-to-locker-recipient)?\/?$/i;
const CAPABILITY_VALUE = /^[A-Za-z0-9_-]{4,256}$/;
// eslint-disable-next-line no-control-regex -- control characters are what this rejects
const CONTROL_CHARACTER = /[\x00-\x1f\x7f]/;
const ALLOWED_QUERY_KEYS = new Set([
  'hash',
  'cliente',
  'numeroUnico',
  'referencia',
  'fecha',
  'clave',
  'user',
  'idioma',
  'expedicion',
  'tipoMail',
  'error',
  'origen',
  'usuario',
]);

/** An Instabox recipient's notification link, bound to its complete parcel identifier. */
export function validateInstaboxTrackingUrl(rawUrl: string, trackingNumber: string): string {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete Instabox notification URL'); }
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || url.hostname !== 'track.instabox.com'
    || url.username || url.password || (url.port && url.port !== '443') || url.hash) {
    throw new TypeError('Instabox notification links must use https://track.instabox.com');
  }
  const match = INSTABOX_PATH.exec(url.pathname);
  if (!match || match[1]!.toUpperCase() !== normalizeTrackingNumber(trackingNumber)) {
    throw new TypeError('The Instabox URL must name this complete parcel identifier');
  }
  const codes = [...url.searchParams].filter(([key]) => key === 'authCode' || key === 'c');
  if (codes.length !== 1 || !/^[A-Za-z0-9_-]{16,160}$/.test(codes[0]![1])) {
    throw new TypeError('The Instabox notification URL must include its verification code');
  }
  for (const [key, value] of url.searchParams) {
    if (!['authCode', 'c'].includes(key) && (!/^utm_(?:source|medium|campaign|content|term)$/.test(key) || value.length > 256)) {
      throw new TypeError('The Instabox URL contains an unsupported parameter');
    }
  }
  url.pathname = url.pathname.replace(match[1]!, normalizeTrackingNumber(trackingNumber));
  url.search = new URLSearchParams([codes[0]!]).toString();
  return url.toString();
}

const BUDBEE_HOSTS: ReadonlySet<string> = new Set(['track.budbee.com', 'tracking.budbee.com']);
const BUDBEE_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?([a-z0-9]{8,20})(?:\/(?:verify|locker-to-locker-(?:recipient|sender)))?\/?$/i;

/** What a link to Budbee's tracker gives a lookup, with the link as it is kept. */
export interface BudbeeLink {
  url: string;
  /** The parcel id as the link writes it. */
  id: string;
  /** The code that opens the parcel, which the links in Budbee's own messages carry; null without one. */
  code: string | null;
}

/**
 * A link to Budbee's tracker for this parcel, kept with its code alone. The locker tracker takes the code in
 * `authCode`, the older one in `auth`. A link without a code is one too, as a shop or the tracker's own address bar
 * gives it: it names the parcel and opens nothing.
 */
export function readBudbeeTrackingUrl(rawUrl: string, trackingNumber: string): BudbeeLink {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete Budbee tracking link'); }
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || !BUDBEE_HOSTS.has(url.hostname)
    || url.username || url.password || url.port) {
    throw new TypeError('Budbee tracking links must use https://track.budbee.com or https://tracking.budbee.com');
  }
  const id = BUDBEE_PATH.exec(url.pathname)?.[1];
  if (!id || normalizeTrackingNumber(id) !== normalizeTrackingNumber(trackingNumber)) {
    throw new TypeError('The Budbee link must name this complete parcel ID');
  }
  const codes = [...url.searchParams].filter(([key]) => key === 'authCode' || key === 'auth');
  // The code goes into a request header: printable characters without a space.
  if (codes.length > 1 || codes.some(([, value]) => !/^[\w.~+/=-]{4,512}$/.test(value))) {
    throw new TypeError('The Budbee link holds a code that is not complete');
  }
  const kept = new URL(url.pathname, url.origin);
  if (codes[0]) kept.search = new URLSearchParams([codes[0]]).toString();
  return { url: kept.toString(), id, code: codes[0]?.[1] ?? null };
}

/** A Budbee tracking link as it is kept (`readBudbeeTrackingUrl`). */
export function validateBudbeeTrackingUrl(rawUrl: string, trackingNumber: string): string {
  return readBudbeeTrackingUrl(rawUrl, trackingNumber).url;
}

// A Trusk order page: `/<order>`, or `/<language>/<order>` as older messages wrote it.
const TRUSK_PATH = /^\/(?:[a-z]{2}\/)?([A-Za-z0-9_-]{6,32})\/?$/;

/**
 * A Trusk order link, bound to its whole order id, as `https://track.trusk.com/<order>`. The id
 * is case-sensitive and the tracking number keeps it only in capitals, so the link carries it.
 */
export function validateTruskTrackingUrl(rawUrl: string, trackingNumber: string): string {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete Trusk order link'); }
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || url.hostname !== 'track.trusk.com'
    || url.username || url.password || (url.port && url.port !== '443') || url.hash) {
    throw new TypeError('Trusk order links must use https://track.trusk.com');
  }
  const match = TRUSK_PATH.exec(url.pathname);
  if (!match || normalizeTrackingNumber(match[1]!) !== normalizeTrackingNumber(trackingNumber)) {
    throw new TypeError('The Trusk link must name this complete order');
  }
  for (const [key, value] of url.searchParams) {
    if (!/^utm_(?:source|medium|campaign|content|term)$/.test(key) || value.length > 256) {
      throw new TypeError('The Trusk link contains an unsupported parameter');
    }
  }
  return `https://track.trusk.com/${match[1]}`;
}

/** The host of 7 Hours Express's tracking page and of the service it asks. */
export const SEVEN_HOURS_HOST = 'api.7hoursexpress.com';
// The tracking page reads the order from its objectId parameter and its language from language.
const SEVEN_HOURS_PATH = /^\/tracking\/?$/;
const SEVEN_HOURS_ORDER = /^[A-Za-z0-9]{6,32}$/;
const SEVEN_HOURS_LANGUAGES = new Set(['en', 'cn', 'tw']);

/**
 * A 7 Hours Express tracking link, bound to its whole order id, as
 * `https://api.7hoursexpress.com/tracking/?objectId=<order>`. The id is case-sensitive and the
 * tracking number keeps it only in capitals, so the link carries it.
 */
export function validateSevenHoursTrackingUrl(rawUrl: string, trackingNumber: string): string {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete 7 Hours Express tracking link'); }
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || url.hostname !== SEVEN_HOURS_HOST
    || url.username || url.password || (url.port && url.port !== '443') || url.hash || !SEVEN_HOURS_PATH.test(url.pathname)) {
    throw new TypeError(`7 Hours Express tracking links must open https://${SEVEN_HOURS_HOST}/tracking/`);
  }
  const orders = url.searchParams.getAll('objectId');
  if (orders.length !== 1 || !SEVEN_HOURS_ORDER.test(orders[0]!)
    || normalizeTrackingNumber(orders[0]!) !== normalizeTrackingNumber(trackingNumber)) {
    throw new TypeError('The 7 Hours Express link must name this complete order');
  }
  for (const [key, value] of url.searchParams) {
    if (key === 'objectId' || (key === 'language' && SEVEN_HOURS_LANGUAGES.has(value))) continue;
    if (!/^utm_(?:source|medium|campaign|content|term)$/.test(key) || value.length > 256) {
      throw new TypeError('The 7 Hours Express link contains an unsupported parameter');
    }
  }
  return `https://${SEVEN_HOURS_HOST}/tracking/?objectId=${orders[0]}`;
}

/** The host of Pickup Mtaani's tracking page. */
export const PICKUP_MTAANI_HOST = 'new.pickupmtaani.com';
const PICKUP_MTAANI_CODE = /^(?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{3,59}$/;

/**
 * A Pickup Mtaani tracking link, bound to its whole package code, as
 * `https://new.pickupmtaani.com/track-package?package=<code>`. The page also reads a code given as
 * the whole query. The tracker matches a code with its hyphens and letter case, and the tracking
 * number keeps it only in capitals without hyphens, so the link carries it.
 */
export function validatePickupMtaaniTrackingUrl(rawUrl: string, trackingNumber: string): string {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete Pickup Mtaani tracking link'); }
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || url.hostname !== PICKUP_MTAANI_HOST
    || url.username || url.password || (url.port && url.port !== '443') || url.hash || !/^\/track-package\/?$/.test(url.pathname)) {
    throw new TypeError(`Pickup Mtaani tracking links must open https://${PICKUP_MTAANI_HOST}/track-package`);
  }
  const entries = [...url.searchParams];
  const named = url.searchParams.getAll('package');
  // As the page reads it: the package parameter, else a lone query without a value.
  const whole = entries.length === 1 && entries[0]![0] !== 'package' && entries[0]![1] === '' && !url.search.includes('=');
  const code = named.length === 1 ? named[0]!.trim() : !named.length && whole ? entries[0]![0].trim() : '';
  if (!PICKUP_MTAANI_CODE.test(code) || normalizeTrackingNumber(code) !== normalizeTrackingNumber(trackingNumber)) {
    throw new TypeError('The Pickup Mtaani link must name this complete package code');
  }
  for (const [key, value] of named.length ? entries : []) {
    if (key === 'package') continue;
    if (!/^utm_(?:source|medium|campaign|content|term)$/.test(key) || value.length > 256) {
      throw new TypeError('The Pickup Mtaani link contains an unsupported parameter');
    }
  }
  return `https://${PICKUP_MTAANI_HOST}/track-package?package=${code}`;
}

/** The host of Steadfast Courier's tracking pages. */
export const STEADFAST_HOST = 'steadfast.com.bd';
// The private code of the recipient's text message, as Steadfast's tracking form takes it.
const STEADFAST_TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
// Steadfast's own tracking codes, which its page shows: SFR, the date, ST and nine hexadecimal
// characters, or the older eight to eleven hexadecimal characters.
const STEADFAST_CODE = /^(?:SFR\d{6}ST[0-9A-F]{9}|[0-9A-F]{8,11})$/;

/**
 * The tracking number a Steadfast link's private code stands for: the code in capitals without its
 * hyphens and underscores, as a tracking number keeps letters and digits. The link keeps the code.
 */
export function steadfastLinkNumber(code: string): string {
  return code.replace(/[-_]/g, '').toUpperCase();
}

/**
 * A Steadfast tracking link from the recipient's text message, `https://steadfast.com.bd/tl/<code>`
 * (or `/t/<code>`), kept as `/tl/<code>`. The code opens the parcel to whoever holds the link, and the
 * tracking code alone opens nothing, so the link carries it. It goes with the number its code stands
 * for, or with a Steadfast tracking code typed beside it, which the page it opens must show.
 */
export function validateSteadfastTrackingUrl(rawUrl: string, trackingNumber: string): string {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete Steadfast tracking link'); }
  const path = /^\/tl?\/([^/]+)\/?$/.exec(url.pathname);
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || (url.hostname !== STEADFAST_HOST && url.hostname !== `www.${STEADFAST_HOST}`)
    || url.username || url.password || (url.port && url.port !== '443') || url.hash || !path) {
    throw new TypeError(`Steadfast tracking links must open https://${STEADFAST_HOST}/tl/`);
  }
  const code = path[1]!;
  // The page answers a tracking code in place of the private code as an expired link.
  if (STEADFAST_CODE.test(code.toUpperCase())) {
    throw new TypeError('Paste the link from Steadfast’s text message: a tracking code in the link opens nothing');
  }
  const number = normalizeTrackingNumber(trackingNumber);
  if (!STEADFAST_TOKEN.test(code) || (steadfastLinkNumber(code) !== steadfastLinkNumber(number) && !STEADFAST_CODE.test(number))) {
    throw new TypeError('The Steadfast link must be the one for this parcel');
  }
  for (const [key, value] of url.searchParams) {
    if (!/^utm_(?:source|medium|campaign|content|term)$/.test(key) || value.length > 256) {
      throw new TypeError('The Steadfast link contains an unsupported parameter');
    }
  }
  return `https://${STEADFAST_HOST}/tl/${code}`;
}

/** A Mondial Relay link that names the shop's brand beside the shipment. */
export interface MondialRelayShopLink {
  /** The link as it is kept, on the French site. */
  url: string;
  /** The brand's two characters, private like the postcode they stand for. */
  brand: string;
}

/**
 * Read the shop's brand from a Mondial Relay tracking link for this 8-digit shipment, which its tracker finds with the
 * brand and no postcode. The site's page reads the brand from `codeMarque` or `m`, or from the first two characters of
 * the shop's account in `ens` or `cmrq`. Null for a link that names no brand, another shipment or another site, and for
 * a longer number, which needs neither.
 */
export function readMondialRelayShopUrl(rawUrl: string, trackingNumber: string): MondialRelayShopLink | null {
  const shipment = normalizeTrackingNumber(trackingNumber);
  if (rawUrl.length > 4096 || !/^\d{8}$/.test(shipment)) return null;
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  const rule = linkRulesForHost(url.hostname).find((candidate) => candidate.carrier === 'mondial-relay'
    && normalizeTrackingNumber(numberFromRule(url, candidate) ?? '') === shipment);
  const brand = /^[A-Z0-9]{2}/i.exec(queryParam(url, rule?.capabilityParams ?? [])?.trim() ?? '')?.[0];
  return brand ? { url: `https://www.mondialrelay.fr/suivi-de-colis/?codeMarque=${brand}&numeroExpedition=${shipment}`, brand } : null;
}

/** A carrier's own link that stands for an input, as it is kept with the parcel; null for a link that stands for none. */
export function standInUrl(kind: CarrierUrlStandIn, rawUrl: string, trackingNumber: string): string | null {
  switch (kind) {
    case 'mondialRelayShopUrl': return readMondialRelayShopUrl(rawUrl, trackingNumber)?.url ?? null;
    default: return kind satisfies never;
  }
}

// The Freightways networks' domains. Their receiver sites and older ITNG
// servlet look a customer printed label up with the sender's account.
const FREIGHTWAYS_DOMAINS: Readonly<Record<string, string>> = {
  'nz-couriers': 'nzcouriers.co.nz',
  'post-haste': 'posthaste.co.nz',
  'castle-parcels': 'castleparcels.co.nz',
  'now-couriers': 'nowcouriers.co.nz',
};
const FREIGHTWAYS_SERVLET = /^\/[a-z]+\/servlet\/ITNG_TAndTServlet\/?$/i;
// A customer printed label's composite id: its consignment number, a letter,
// the sender's account and a count.
const FREIGHTWAYS_COMPOSITE = /^CU\.\.([A-Z0-9]{4,40})\.([A-Z0-9])\.([A-Z0-9]{3,16})\.(\d{1,3})$/i;
const FREIGHTWAYS_ACCOUNT = /^[A-Z0-9]{3,16}$/i;

/** A Freightways link that names a customer printed label with its sender's account. */
export interface FreightwaysTrackingLink {
  /** The link on the network's receiver site. */
  url: string;
  /** The sender's account. */
  account: string;
  /** The consignment number, which is the tracking number. */
  consignment: string;
}

/**
 * Read a Freightways network's link that names the sender's account beside a
 * customer printed label's consignment number: the receiver site's
 * `?consignmentid=CU..{consignment}.{letter}.{account}.{n}`, or its or the ITNG
 * servlet's `customer_number` (or `customer_id`) and `consignment_id` (or
 * `consignment_id_ref`). The link is bound to the network's domain and to the
 * complete tracking number, and kept as a receiver site link.
 */
export function readFreightwaysTrackingUrl(rawUrl: string, trackingNumber: string, carrierId: string): FreightwaysTrackingLink {
  const domain = FREIGHTWAYS_DOMAINS[carrierId];
  if (!domain) throw new TypeError('This carrier takes no Freightways tracking link');
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete tracking link'); }
  const host = url.hostname.toLowerCase();
  if (rawUrl.length > 4096 || !['https:', 'http:'].includes(url.protocol) || url.username || url.password
    || (url.port && !['80', '443'].includes(url.port)) || (host !== domain && !host.endsWith(`.${domain}`))) {
    throw new TypeError(`The tracking link must be on ${domain}`);
  }
  const receiver = host === `receiver.${domain}` && /^\/?$/.test(url.pathname);
  if (!receiver && !FREIGHTWAYS_SERVLET.test(url.pathname)) throw new TypeError('Paste the receiver link from the shipping email');
  /** A parameter by any of its names, whatever their case; two different values are refused. */
  const param = (...names: string[]) => {
    const values = new Set([...url.searchParams].filter(([key]) => names.includes(key.toLowerCase())).map(([, value]) => value.trim()));
    if (values.size > 1) throw new TypeError('The tracking link names two consignments');
    return [...values][0];
  };
  const number = normalizeTrackingNumber(trackingNumber);
  if (!/^[A-Z0-9]{4,40}$/.test(number)) throw new TypeError('The tracking link belongs to a different tracking number');
  const composite = receiver ? param('consignmentid') : undefined;
  if (composite) {
    const parts = FREIGHTWAYS_COMPOSITE.exec(composite);
    if (!parts) throw new TypeError('The tracking link must name the sender’s account');
    if (normalizeTrackingNumber(parts[1]!) !== number) throw new TypeError('The tracking link belongs to a different tracking number');
    const account = parts[3]!.toUpperCase();
    return { url: `https://receiver.${domain}/?consignmentid=CU..${number}.${parts[2]!.toUpperCase()}.${account}.${parts[4]}`,
      account, consignment: number };
  }
  const account = param('customer_number', 'customer_id');
  const consignment = param('consignment_id', 'consignment_id_ref');
  if (!account || !consignment || !FREIGHTWAYS_ACCOUNT.test(account)) throw new TypeError('The tracking link must name the sender’s account');
  if (normalizeTrackingNumber(consignment) !== number) throw new TypeError('The tracking link belongs to a different tracking number');
  return { url: `https://receiver.${domain}/?request_id=3&customer_number=${account.toUpperCase()}&consignment_id=${number}`,
    account: account.toUpperCase(), consignment: number };
}

/** A Freightways network's link with the sender's account, as the receiver site link it keeps. */
export function validateFreightwaysTrackingUrl(rawUrl: string, trackingNumber: string, carrierId: string): string {
  return readFreightwaysTrackingUrl(rawUrl, trackingNumber, carrierId).url;
}

export function validatePlanzerSharedUrl(rawUrl: string, trackingNumber: string): string {
  const value = rawUrl.trim();
  if (value.length < 1 || value.length > 4_096) {
    throw new TypeError('Paste the complete Planzer tracking URL');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new TypeError('Paste a valid Planzer tracking URL', { cause: error });
  }
  if (
    url.protocol !== 'https:'
    || url.hostname.toLowerCase() !== PLANZER_SHARED_HOST
    || url.username
    || url.password
    || (url.port && url.port !== '443')
    || url.hash
  ) {
    throw new TypeError(`Planzer shared links must use https://${PLANZER_SHARED_HOST}`);
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (error) {
    throw new TypeError('Paste a valid Planzer tracking URL', { cause: error });
  }
  const match = PLANZER_SHARED_PATH.exec(pathname);
  if (!match) throw new TypeError('Paste a Planzer shared shipment URL');
  if (normalizeTrackingNumber(match[1]!) !== normalizeTrackingNumber(trackingNumber)) {
    throw new TypeError('The Planzer URL belongs to a different tracking number');
  }
  const accessKeys = url.searchParams.getAll('accessKey');
  if (accessKeys.length !== 1 || !PLANZER_ACCESS_KEY.test(accessKeys[0]!)) {
    throw new TypeError('The Planzer URL must include its accessKey');
  }
  return url.toString();
}

const PLANZER_APP_HOST = 'tracking.app.planzer.ch';

/** The link in Planzer's own messages, as it is kept, with the shipment it names and the token that opens it. */
export interface PlanzerDeliveryLink { url: string; shipment: string; token: string }

/** Whether the URL is on Planzer's tracking app, which its messages link to, rather than a shared shipment's page. */
export function isPlanzerDeliveryUrl(url: string): boolean {
  return URL.canParse(url) && new URL(url).hostname === PLANZER_APP_HOST;
}

/**
 * The link in Planzer's messages, `tracking.app.planzer.ch/delivery/info?deliveryNumber=…&t=…`, for this parcel. It
 * names the shipment: the tracked number or its shipment half, or any shipment beside a parcel number (`91…`), which
 * shares no digit with it and which the tracker's reply must then list.
 */
export function readPlanzerDeliveryUrl(rawUrl: string, trackingNumber: string): PlanzerDeliveryLink {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete link from Planzer\u2019s message'); }
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || url.hostname !== PLANZER_APP_HOST || url.username || url.password || url.port) {
    throw new TypeError(`Planzer links must use https://${PLANZER_APP_HOST}`);
  }
  const named = queryParam(url, ['deliveryNumber'])?.trim() ?? '';
  const shipment = planzerShipmentNumber(named);
  const number = normalizeTrackingNumber(trackingNumber);
  if (!/^\d{4,22}$/.test(shipment) || !(shipment === planzerShipmentNumber(number)
    || (/^91\d{18,20}$/.test(number) && /^\d{6,10}$/.test(shipment)))) {
    throw new TypeError('The Planzer link belongs to a different tracking number');
  }
  // The page drops the dot a mail app reads into the link's end. The token goes into a request header.
  const token = (queryParam(url, ['t']) ?? '').trim().replace(/\.$/, '');
  if (!/^[\w.~+/=-]{4,1024}$/.test(token)) throw new TypeError('The Planzer link must include its access code');
  return { url: `https://${PLANZER_APP_HOST}/delivery/info?${new URLSearchParams({ deliveryNumber: shipment, t: token }).toString()}`, shipment, token };
}

/** A link from Planzer's messages as it is kept (`readPlanzerDeliveryUrl`). */
export function validatePlanzerDeliveryUrl(rawUrl: string, trackingNumber: string): string {
  return readPlanzerDeliveryUrl(rawUrl, trackingNumber).url;
}

/**
 * A Dachser shipment's public detail link, bound to its number, in one form however it was
 * written: no slash after the path, the bare number, nothing percent-encoded in the access
 * parameters. A consumer can then store the link beside its number and compare the two as text.
 */
export function validateDachserTrackingUrl(rawUrl: string, trackingNumber: string): string {
  const value = rawUrl.trim();
  if (value.length < 1 || value.length > 4_096) {
    throw new TypeError('Paste the complete Dachser tracking URL');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new TypeError('Paste a valid Dachser tracking URL', { cause: error });
  }
  if (
    url.protocol !== 'https:'
    || url.hostname.toLowerCase() !== DACHSER_HOST
    || url.username
    || url.password
    || (url.port && url.port !== '443')
    || url.hash
  ) throw new TypeError(`Dachser links must use https://${DACHSER_HOST}`);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (error) {
    throw new TypeError('Paste a valid Dachser tracking URL', { cause: error });
  }
  if (pathname !== DACHSER_PAGE_PATH && pathname !== `${DACHSER_PAGE_PATH}/`) {
    throw new TypeError('Paste a Dachser public shipment detail URL');
  }

  const values = new Map<string, string>();
  for (const [name, parameter] of url.searchParams) {
    if (!ALLOWED_QUERY_KEYS.has(name)) {
      throw new TypeError('The Dachser URL contains an unsupported parameter');
    }
    if (values.has(name)) throw new TypeError('The Dachser URL contains a duplicate parameter');
    if (!parameter || parameter.length > 256 || CONTROL_CHARACTER.test(parameter)) {
      throw new TypeError('The Dachser URL contains an invalid parameter');
    }
    values.set(name, parameter);
  }
  const uniqueNumber = values.get('numeroUnico');
  if (!uniqueNumber) throw new TypeError('The Dachser URL must include its shipment number');
  if (normalizeTrackingNumber(uniqueNumber) !== normalizeTrackingNumber(trackingNumber)) {
    throw new TypeError('The Dachser URL belongs to a different tracking number');
  }
  const capabilityHash = values.get('hash');
  const capabilityKey = values.get('clave');
  const capabilityDate = values.get('fecha');
  const hasHash = Boolean(capabilityHash && CAPABILITY_VALUE.test(capabilityHash));
  const hasKey = Boolean(
    capabilityKey
    && capabilityDate
    && CAPABILITY_VALUE.test(capabilityKey)
    && /^\d{8}$/.test(capabilityDate),
  );
  if (!hasHash && !hasKey) {
    throw new TypeError('The Dachser URL must include its access parameters');
  }
  url.protocol = 'https:';
  url.hostname = DACHSER_HOST;
  url.port = '';
  url.pathname = DACHSER_PAGE_PATH;
  // Written again only when one of these is spelled another way: the rest of the query stays as pasted.
  values.set('numeroUnico', normalizeTrackingNumber(trackingNumber));
  const written = url.search.slice(1).split('&');
  if (['numeroUnico', 'hash', 'clave', 'fecha'].some((name) => values.has(name) && !written.includes(`${name}=${values.get(name)}`))) {
    url.search = new URLSearchParams([...values]).toString();
  }
  return url.toString();
}

const AMAZON_SHARE_PATH = /^\/progress-tracker\/package\/share\/?$/;
const AMAZON_SHARE_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An Amazon share token's dashed lower-case form, from the token or the tracking number it normalizes to. */
export function amazonShareToken(raw: string): string | undefined {
  const hex = raw.trim().toLowerCase().replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/.test(hex)) return undefined;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** An Amazon store's shared package tracking link, read into its store and token. */
export interface AmazonShareLink {
  /** The domain after `amazon.`, such as `co.uk`. */
  store: string;
  /** The share token, dashed and lower case. */
  token: string;
  /** The link as Amazon's app shares it, without the referral tag. */
  url: string;
}

/**
 * Read the link the Amazon app's Share tracking button gives, bound to the complete
 * share token the tracking number holds. It is kept on the store's `www` host with
 * Amazon's own parameters, whatever referral tags the pasted link carried. A gift's
 * link (`giftView=1&vt=SHARED_GIFT_TRACKING`), which a buyer shares with the gift's
 * recipient, stays one.
 */
export function readAmazonShareUrl(rawUrl: string, trackingNumber: string): AmazonShareLink {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete Amazon tracking link'); }
  const host = url.hostname.toLowerCase();
  const store = host.replace(/^(?:www\.)?amazon\./, '');
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
    || store === host || !Object.hasOwn(AMAZON_STORE_COUNTRIES, store)) {
    throw new TypeError('Amazon tracking links must be on an Amazon store’s https address');
  }
  if (!AMAZON_SHARE_PATH.test(url.pathname)) throw new TypeError('Paste the link from Amazon’s Share tracking button');
  const tokens = url.searchParams.getAll('shareToken');
  if (tokens.length !== 1 || !AMAZON_SHARE_TOKEN.test(tokens[0]!)) {
    throw new TypeError('The Amazon tracking link must include its share token');
  }
  const token = tokens[0]!.toLowerCase();
  if (amazonShareToken(trackingNumber) !== token) throw new TypeError('The Amazon tracking link belongs to a different parcel');
  const view = url.searchParams.get('vt') === 'SHARED_GIFT_TRACKING' || url.searchParams.get('giftView') === '1'
    ? 'giftView=1&vt=SHARED_GIFT_TRACKING' : 'vt=SHARED_PACKAGE_TRACKING';
  return { store, token, url: `https://www.amazon.${store}/progress-tracker/package/share/?unauthenticated=1&${view}&shareToken=${token}` };
}

/** An Amazon shared package tracking link, as the link it keeps. */
export function validateAmazonShareUrl(rawUrl: string, trackingNumber: string): string {
  return readAmazonShareUrl(rawUrl, trackingNumber).url;
}

const TEMU_SHARE_HOST = 'share.temu.com';
const TEMU_SHARE_PATH = /^\/([A-Za-z0-9]{6,24})\/?$/;

/**
 * The short link Temu's Share tracking button gives, `https://share.temu.com/<code>`, without
 * anything after its code. Neither the link nor its code names the parcel, so nothing here binds it
 * to a number: the page it opens shows the parcel's own, with its middle starred, which the adapter
 * compares.
 */
export function validateTemuShareUrl(rawUrl: string): string {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete Temu tracking link'); }
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
    || url.hostname.toLowerCase() !== TEMU_SHARE_HOST) {
    throw new TypeError(`Temu tracking links must be on https://${TEMU_SHARE_HOST}`);
  }
  const code = TEMU_SHARE_PATH.exec(url.pathname)?.[1];
  if (!code) throw new TypeError('Paste the link from Temu’s Share tracking button');
  return `https://${TEMU_SHARE_HOST}/${code}`;
}

// The track and trace host of each carrier that runs the Mendrix transport system's tracking app.
const MENDRIX_HOSTS: Readonly<Record<string, string>> = {
  'max-pakket': 'emens.mendrix.cloud',
};
const MENDRIX_LINK_PATH = /^\/TrackAndTrace\/tnt\/?$/i;
/** A Mendrix Track & Trace code, as its links and its app show it: MXTT and hexadecimal digits. */
export const MENDRIX_TRACE_CODE = /^MXTT[0-9A-F]{8,32}$/;
const MENDRIX_ORDER_ID = /^[1-9]\d{0,11}$/;

/** A Mendrix tracking link, read into the Track & Trace code and the order it opens. */
export interface MendrixTrackingLink {
  /** The link as the tracking app's emails give it, with no other parameter. */
  url: string;
  /** The tracking app's host. */
  host: string;
  /** The Track & Trace code, which is the tracking number. */
  code: string;
  /** The transport order the code belongs to. */
  orderId: string;
}

/**
 * Read a Mendrix tracking link, `https://<host>/TrackAndTrace/tnt?Tracecode=<code>&OrderId=<order>`,
 * bound to the carrier's tracking host and to the complete Track & Trace code. The app opens an
 * order only with its code and its order number, or with its code and the delivery address.
 */
export function readMendrixTrackingUrl(rawUrl: string, trackingNumber: string, carrierId: string): MendrixTrackingLink {
  const host = MENDRIX_HOSTS[carrierId];
  if (!host) throw new TypeError('This carrier takes no Mendrix tracking link');
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete tracking link'); }
  if (rawUrl.length > 4096 || url.protocol !== 'https:' || url.hostname.toLowerCase() !== host || url.username || url.password
    || (url.port && url.port !== '443') || url.hash || !MENDRIX_LINK_PATH.test(url.pathname)) {
    throw new TypeError(`The tracking link must open https://${host}/TrackAndTrace/tnt`);
  }
  /** A parameter by its name, whatever its case; two values are refused. */
  const param = (name: string) => {
    const values = [...url.searchParams].filter(([key]) => key.toLowerCase() === name).map(([, value]) => value.trim());
    return values.length === 1 ? values[0]! : undefined;
  };
  for (const [key, value] of url.searchParams) {
    if (!['tracecode', 'orderid'].includes(key.toLowerCase())
      && (!/^utm_(?:source|medium|campaign|content|term)$/.test(key) || value.length > 256)) {
      throw new TypeError('The tracking link contains an unsupported parameter');
    }
  }
  const code = param('tracecode')?.toUpperCase();
  if (!code || !MENDRIX_TRACE_CODE.test(code) || code !== normalizeTrackingNumber(trackingNumber)) {
    throw new TypeError('The tracking link must name this complete Track & Trace code');
  }
  const orderId = param('orderid');
  if (!orderId || !MENDRIX_ORDER_ID.test(orderId)) throw new TypeError('The tracking link must include its order number');
  return { url: `https://${host}/TrackAndTrace/tnt?Tracecode=${code}&OrderId=${orderId}`, host, code, orderId };
}

/** A Mendrix tracking link, as the link it keeps. */
export function validateMendrixTrackingUrl(rawUrl: string, trackingNumber: string, carrierId: string): string {
  return readMendrixTrackingUrl(rawUrl, trackingNumber, carrierId).url;
}

const TRANS_O_FLEX_HOSTS: ReadonlySet<string> = new Set(['trans-o-flex.com', 'www.trans-o-flex.com']);
const TRANS_O_FLEX_PATH = /^\/sendungsverfolgung\/tracking\/?$/;

/** What a link to trans-o-flex's guest tracker gives a lookup, with the link as it is kept. */
export interface TransOFlexLink {
  url: string;
  type: 'barcode' | 'ref' | null;
  postcode: string | null;
  houseNumber: string | null;
}

/**
 * A link to trans-o-flex's guest tracker for this number, as shippers send it: the number in `ref`,
 * how the tracker reads it in `type`, and possibly the delivery postcode in `zip` and the house
 * number in `streetno`, which the tracker fills into its form. It is kept with those parameters
 * alone; a postcode, house number or type that is not one is left out rather than refused, since
 * the number alone still names the parcel.
 */
export function readTransOFlexTrackingUrl(rawUrl: string, trackingNumber: string): TransOFlexLink {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete trans-o-flex tracking link'); }
  if (rawUrl.length > 2048 || !['https:', 'http:'].includes(url.protocol) || !TRANS_O_FLEX_HOSTS.has(url.hostname)
    || url.username || url.password || url.port || !TRANS_O_FLEX_PATH.test(url.pathname)) {
    throw new TypeError('trans-o-flex tracking links must open www.trans-o-flex.com/sendungsverfolgung/tracking');
  }
  const refs = url.searchParams.getAll('ref');
  const number = normalizeTrackingNumber(trackingNumber);
  if (refs.length !== 1 || normalizeTrackingNumber(refs[0]!) !== number) {
    throw new TypeError('The trans-o-flex link must name this complete tracking number');
  }
  const one = (name: string) => {
    const values = url.searchParams.getAll(name);
    return values.length === 1 ? values[0]!.trim() : '';
  };
  const type = one('type');
  const zip = one('zip');
  const postcode = /^\d{4,5}$/.test(zip) ? zip : null;
  const houseNumber = houseNumberText(one('streetno'));
  const kept = new URLSearchParams({ ref: number });
  const readType = type === 'barcode' || type === 'ref' ? type : null;
  if (readType) kept.set('type', readType);
  if (postcode) kept.set('zip', postcode);
  if (houseNumber) kept.set('streetno', houseNumber);
  return { url: `https://www.trans-o-flex.com/sendungsverfolgung/tracking?${kept}`, type: readType, postcode, houseNumber };
}

/**
 * The guest tracker's link for this number with a typed delivery address in it, as a shipper's link carries one; null
 * when the postcode or house number is not one. A barcode that ends in its postcode needs none typed.
 */
export function transOFlexAddressUrl(trackingNumber: string, postcode: string, houseNumber: string): string | null {
  const number = normalizeTrackingNumber(trackingNumber);
  const query = new URLSearchParams({ ref: number, type: number.length === 24 ? 'barcode' : 'ref',
    zip: /^\d{17}49(\d{5})$/.exec(number)?.[1] ?? postcode.trim(), streetno: houseNumber });
  const link = readTransOFlexTrackingUrl(`https://www.trans-o-flex.com/sendungsverfolgung/tracking?${query}`, number);
  return link.postcode && link.houseNumber ? link.url : null;
}

/** A trans-o-flex tracking link as it is kept (`readTransOFlexTrackingUrl`). */
export function validateTransOFlexTrackingUrl(rawUrl: string, trackingNumber: string): string {
  return readTransOFlexTrackingUrl(rawUrl, trackingNumber).url;
}

const TRACK_YOUR_PARCEL_HOSTS: ReadonlySet<string> = new Set(['trackyourparcel.eu', 'www.trackyourparcel.eu']);
const TRACK_YOUR_PARCEL_PATH = /^\/(?:index\.php|showparcelinfo\.asp)?$/i;

/** What a TrackYourParcel link opens its parcel with: the client's code, or the delivery country and postcode. */
export interface TrackYourParcelLink {
  /** The link as it is kept, with the parameters that open the parcel alone. */
  url: string;
  /** The parcel's reference as the link writes it: a shop order number, TrackYourParcel's own number or the last carrier's. */
  reference: string;
}

/**
 * A link to TrackYourParcel's page for this number. Shops send the reference (`KC`) with their client code (`AN`),
 * and often a signature (`HASH`) with which the page shows the delivery address too. The site's own form gives the
 * reference (`orderref`) with the delivery country and postcode. Anything else in the link, as the delivery code (`ABC`)
 * the page opens without and a mailing tool's parameters, is left out.
 */
export function readTrackYourParcelUrl(rawUrl: string, trackingNumber: string): TrackYourParcelLink {
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { throw new TypeError('Paste the complete TrackYourParcel link'); }
  if (rawUrl.length > 2048 || !['https:', 'http:'].includes(url.protocol) || !TRACK_YOUR_PARCEL_HOSTS.has(url.hostname.toLowerCase())
    || url.username || url.password || url.port || !TRACK_YOUR_PARCEL_PATH.test(url.pathname)) {
    throw new TypeError('TrackYourParcel links must open www.trackyourparcel.eu');
  }
  /** A parameter by its name, whatever its case; two values are none. */
  const one = (name: string) => {
    const values = [...url.searchParams].filter(([key]) => key.toLowerCase() === name).map(([, value]) => value.trim());
    return values.length === 1 ? values[0]! : '';
  };
  const reference = one('kc') || one('orderref');
  if (!/^[A-Za-z0-9-]{4,40}$/.test(reference) || normalizeTrackingNumber(reference) !== normalizeTrackingNumber(trackingNumber)) {
    throw new TypeError('The TrackYourParcel link must name this complete number');
  }
  const kept = new URLSearchParams();
  if (one('kc')) {
    const client = one('an');
    if (!/^[A-Za-z0-9]{6,20}$/.test(client)) throw new TypeError('The TrackYourParcel link must include its AN code');
    kept.set('KC', reference);
    kept.set('AN', client);
    if (/^[a-f0-9]{40}$/i.test(one('hash'))) kept.set('HASH', one('hash'));
  } else {
    const country = one('country').toUpperCase();
    const postcode = deliveryPostcodeText(one('postcode'));
    if (!/^[A-Z]{3}$/.test(country) || !DELIVERY_POSTCODE.test(postcode)) {
      throw new TypeError('The TrackYourParcel link must include the delivery country and postcode');
    }
    kept.set('country', country);
    kept.set('orderref', reference);
    kept.set('postcode', postcode);
  }
  return { url: `${TRACK_YOUR_PARCEL_PAGE}?${kept}`, reference };
}

/** A TrackYourParcel link as it is kept (`readTrackYourParcelUrl`). */
export function validateTrackYourParcelUrl(rawUrl: string, trackingNumber: string): string {
  return readTrackYourParcelUrl(rawUrl, trackingNumber).url;
}
