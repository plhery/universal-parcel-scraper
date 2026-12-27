
import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { lookupBudget, readerLanguage, type AdapterFactory, type LookupBudget, type TrackingContext } from '../../core/adapter/index.js';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from '../../core/catalog/postcode.js';
import { IndeterminateError, InputRequiredError, InvalidInputError, NotFoundError, SchemaError, UpstreamHttpError } from '../../core/errors/index.js';
import { sinceLastMove } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult, CarrierStatus } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { withNetworkRetry } from '../../core/runner/networkRetry.js';
import type { Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { paddedDate } from '../../core/time/fields.js';
import { countryCode, firstOccurrence } from '../../core/time/index.js';
import { cleanScalar, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { GLS_LANGUAGES, glsWorded, type GLSLanguage } from './language.js';
import { withNationalPoint } from './nationalPoint.js';
import { GLSShopDirectory } from './shopHours.js';
import {
  classifyDescription, COLLECTION_FAILED, GLS_STATUSES, HELD, noticeNote, PARCELSHOP_SCAN, SENT_BACK, STORED, statusCode,
} from './status.js';

// Protocol provenance (inspected 2026-08-30):
// https://gls-group.eu/EU/en/parcel-tracking
// https://gls-group.eu/media/gls_group_resources/gls_group_witt002_js.js
// The current official frontend uses rstt029 for an anonymous overview, then
// rstt028/<parcel> with the recipient postcode for the detailed event history.
const TRACKING_PAGE = 'https://gls-group.eu/EU/en/parcel-tracking';
const TRACKING_API = 'https://gls-group.eu/app/service/open/rest/GROUP/en';
const PROVIDER = 'GLS Switzerland';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_EVENTS_TO_INSPECT = 500;
const MAX_EVENTS_TO_RETURN = 100;
/** GLS's `lastError` on a 404 overview: an expired parcel, and a number it does not know. */
export const GLS_OVERVIEW_NOT_FOUND: readonly string[] = ['E000', 'E206'];
/** And on a 404 detail, for an expired parcel. */
export const GLS_DETAIL_NOT_FOUND: readonly string[] = ['E000'];
/**
 * And on a 404 detail, for a postcode that does not match the parcel the overview found. GLS also
 * answers E609 to a malformed detail request (a missing owner code or `millis`, a wrong `caller`),
 * so the tests pin that request's shape.
 */
export const GLS_POSTCODE_MISMATCH: readonly string[] = ['E609', 'E800'];

/** GLS has the parcel, but not for the postcode given: the owner has to correct it. */
export function glsPostcodeMismatch(provider: string): InputRequiredError {
  return new InputRequiredError(provider, 'postcode', `${provider} has the parcel, but not for this postcode`, { reason: 'postcode_mismatch' });
}

/**
 * The answer when GLS refuses the postcode: the overview's status, which it shows to anyone, with the postcode
 * marked as not accepted. Any other failure stays one, and so does the refusal over an overview without a status.
 */
export function glsWithoutPostcode(failure: unknown, overview: CarrierResult): CarrierResult {
  if (!(failure instanceof InputRequiredError) || failure.reason !== 'postcode_mismatch' || overview.status === 'unknown') throw failure;
  return { ...overview, ...(overview.events?.length ? {} : { summary_only: true }), dpd_postcode_verified: false };
}

/** GLS's own `lastError` code in a reply's body, or nothing when the body is not GLS's reply. */
export function glsLastError(bytes: Uint8Array): string {
  try {
    const payload = parseJsonBytes(bytes, PROVIDER);
    return isRecord(payload) && typeof payload.lastError === 'string' ? payload.lastError : '';
  } catch {
    return '';
  }
}

export { glsSwitzerlandStatus } from './status.js';

interface ParsedEvent {
  event: CarrierEvent;
  status: CarrierStatus;
  timestamp: number;
  sourceIndex: number;
  /** Staged by its status code rather than its wording. */
  coded: boolean;
}

export interface GLSSwitzerlandOptions {
  timeoutMs?: number;
  now?: () => number;
  /** Test seam; production uses the global fetch. */
  fetcher?: typeof fetch;
  userAgent?: string;
}

/** Kept as a named class: the German folder narrows on it with `instanceof`. */
export class GLSSwitzerlandTrackingError extends NotFoundError {
  constructor() {
    super(PROVIDER);
    this.name = 'GLSSwitzerlandTrackingError';
  }
}

function text(value: unknown, maxLength = 500): string {
  return cleanScalar(value, maxLength);
}

/** Provider strings can carry markup; render them to text before they are shown. */
function plainText(value: unknown, maxLength = 500): string {
  const raw = text(value, Math.max(maxLength * 10, 5_000));
  return raw ? text(load(raw).text(), maxLength) : '';
}

function isReturnParcel(parcel: JsonObject): boolean {
  // retourFlag marks an uncollected/returning parcel regardless of heading, also once its sender has it back
  // ("DELIVERED"). GLS writes it in the progress bar.
  return [parcel, isRecord(parcel.progressBar) ? parcel.progressBar : {}].some((record) => ['retourFlag', 'returnFlag', 'retour']
    .some((key) => record[key] === true || text(record[key], 8).toLocaleLowerCase('en-US') === 'true'));
}

export function normalizeGLSSwitzerlandTrackingNumber(raw: string): string {
  const value = raw.toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  if (!/^(?:(?=[A-Z0-9]{8}$)(?=.*[A-Z])[A-Z0-9]{8}|[A-Z]{6}|\d{11,14})$/.test(value)) {
    throw new InvalidInputError('GLS', 'GLS tracking requires a Track ID of 8 characters or 6 letters, or an 11-to-14-digit parcel number');
  }
  return value;
}

export type GLSPostcodeShape = 4 | 'any';

/**
 * The recipient postcode: four Swiss digits, or with `any` the postcode of any
 * country GLS delivers in. GLS refuses only what no country writes, such as a
 * symbol or fewer than three characters. With `any` only, a Swiss or
 * Liechtenstein postcode written with its country prefix is sent as its four
 * digits, which GLS matches.
 */
export function normalizeGLSSwitzerlandPostcode(raw: string, shape: GLSPostcodeShape = 4): string {
  const value = shape === 'any' ? deliveryPostcodeText(raw).replace(/^(?:CH|FL|LI)[- ]?(?=\d{4}$)/, '') : raw.trim();
  if (!(shape === 'any' ? DELIVERY_POSTCODE : /^\d{4}$/).test(value)) {
    const wanted = shape === 'any' ? 'recipient postcode' : '4-digit recipient postcode';
    throw new InputRequiredError('GLS', `the ${wanted}`, `GLS detailed tracking requires the ${wanted}`);
  }
  return value;
}

export function glsSwitzerlandTrackingUrl(rawTrackingNumber: string): string {
  const url = new URL(TRACKING_PAGE);
  url.searchParams.set('match', normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber));
  return url.toString();
}

export function glsSwitzerlandOverviewApiUrl(
  rawTrackingNumber: string,
  millis = Date.now(),
): string {
  const url = new URL(`${TRACKING_API}/rstt029`);
  url.searchParams.set('match', normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber));
  url.searchParams.set('type', '');
  url.searchParams.set('caller', 'witt002');
  url.searchParams.set('millis', String(millis));
  return url.toString();
}

export function glsSwitzerlandDetailApiUrl(
  rawParcelNumber: string,
  rawPostcode: string,
  millis = Date.now(),
  ownerCode = '',
  postcodeShape: GLSPostcodeShape = 4,
): string {
  const parcelNumber = normalizeGLSSwitzerlandTrackingNumber(rawParcelNumber);
  if (!/^\d{11,14}$/.test(parcelNumber) && trackIdKind(parcelNumber) !== 'track_id') {
    throw new InputRequiredError('GLS', 'the numeric parcel number', 'GLS details require the numeric parcel number');
  }
  const url = new URL(`${TRACKING_API}/rstt028/${encodeURIComponent(parcelNumber)}`);
  url.searchParams.set('caller', 'witt002');
  url.searchParams.set('millis', String(millis));
  url.searchParams.set('postalCode', normalizeGLSSwitzerlandPostcode(rawPostcode, postcodeShape));
  const owner = text(ownerCode, 32);
  if (owner && /^[A-Z0-9_-]+$/i.test(owner)) url.searchParams.set('tuOwnerCode', owner);
  return url.toString();
}

function records(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function normalizedResponseIdentifier(value: unknown): string {
  try {
    return normalizeGLSSwitzerlandTrackingNumber(text(value, 32));
  } catch {
    return '';
  }
}

function referenceIdentifiers(parcel: JsonObject): string[] {
  return records(parcel.references)
    .filter((reference) => ['TRACKID', 'TRACK ID', 'PARCELNUMBER', 'TU'].includes(
      `${text(reference.type, 32)} ${text(reference.name, 32)}`.trim().toLocaleUpperCase('en-US'),
    ) || /track|parcel|paket/i.test(`${text(reference.type)} ${text(reference.name)}`))
    .map((reference) => normalizedResponseIdentifier(reference.value))
    .filter(Boolean);
}

function responseIdentifiers(parcel: JsonObject): string[] {
  return [
    normalizedResponseIdentifier(parcel.tuNo),
    normalizedResponseIdentifier(parcel.trackId),
    normalizedResponseIdentifier(parcel.trackingId),
    ...referenceIdentifiers(parcel),
  ].filter(Boolean);
}

/** A Track ID's kind, eight characters or a notification card's six letters; null for a parcel number. */
function trackIdKind(identifier: string): 'track_id' | 'card' | null {
  if (/^[A-Z]{6}$/.test(identifier)) return 'card';
  return /^[A-Z0-9]{8}$/.test(identifier) ? 'track_id' : null;
}

function parcelRows(payload: unknown): JsonObject[] {
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'GLS returned an invalid tracking response');
  if (Array.isArray(payload.tuStatus)) return records(payload.tuStatus);
  if (payload.tuNo) return [payload];
  throw new SchemaError(PROVIDER, 'GLS did not return tracking details');
}

/** Whether an overview answers a parcel number of 11 or 12 digits with a single row naming only its Track ID. */
function trackIdUnit(parcels: readonly JsonObject[], trackingNumber: string): boolean {
  if (!/^\d{11,12}$/.test(trackingNumber) || parcels.length !== 1) return false;
  const named = responseIdentifiers(parcels[0]!);
  return named.length > 0 && named.every((identifier) => trackIdKind(identifier) === 'track_id');
}

/** Whether a row names a parcel number, or the first 11 digits of a 12-digit one. */
function namesNumber(parcel: JsonObject, trackingNumber: string): boolean {
  return responseIdentifiers(parcel).some((identifier) => identifier === trackingNumber
    || (/^\d{12}$/.test(trackingNumber) && /^\d{11}$/.test(identifier) && trackingNumber.slice(0, 11) === identifier));
}

/**
 * The number the detail request asks for: the parcel number the overview translated the
 * request into, or the eight-character Track ID GLS keeps as the parcel's unit number, as for a
 * GLS Denmark parcel whose Danish numbers are only references, when it was asked or the overview
 * filed the number asked under it alone. Null otherwise.
 */
export function glsDetailParcelNumber(parcel: JsonObject, rawTrackingNumber: string): string | null {
  const unit = normalizedResponseIdentifier(parcel.tuNo);
  if (/^\d{11,14}$/.test(unit)) return unit;
  const asked = normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber);
  return trackIdKind(unit) === 'track_id' && (unit === asked || trackIdUnit([parcel], asked)) ? unit : null;
}

/** GLS Netherlands' own fourteen-digit parcel numbers, outside the `00` form numbers from abroad take. */
const NETHERLANDS_NUMBER = /^(?!00)\d{14}$/;

function filedUnderOtherNumber(): IndeterminateError {
  return new IndeterminateError(PROVIDER, 'GLS filed this number under another parcel number', { reason: 'filed_under_other_number' });
}

/**
 * The overview's row to ask the detail of. The overview files a GLS Netherlands parcel number under another GLS number
 * without echoing it, and the detail names both: a single row is asked for, and `selectGLSDetail` checks it.
 */
export function selectGLSOverview(payload: unknown, rawTrackingNumber: string): JsonObject {
  const parcels = parcelRows(payload);
  return NETHERLANDS_NUMBER.test(normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber)) && parcels.length === 1
    && /^\d{11,12}$/.test(normalizedResponseIdentifier(parcels[0]!.tuNo)) ? parcels[0]! : selectGLSParcel(payload, rawTrackingNumber);
}

/**
 * GLS's refusal of the detail: a postcode that does not match, or a parcel it no longer shows. For a GLS Netherlands
 * number it is about the other number the overview named, and says nothing of the one asked.
 */
export function glsDetailRefusal(error: unknown, parcelNumber: string, rawTrackingNumber: string): unknown {
  const asked = normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber);
  return NETHERLANDS_NUMBER.test(asked) && parcelNumber !== asked && (error instanceof NotFoundError || error instanceof InputRequiredError)
    ? filedUnderOtherNumber() : error;
}

/**
 * The detail's row for the number the detail asked for. Asked by the Track ID an overview filed a parcel number under,
 * it has to name that number: else it is another shipment. So has the row a GLS Netherlands number is filed under.
 */
export function selectGLSDetail(payload: unknown, parcelNumber: string, rawTrackingNumber: string): JsonObject {
  const parcel = selectGLSParcel(payload, parcelNumber);
  const asked = normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber);
  if (NETHERLANDS_NUMBER.test(asked) && !namesNumber(parcel, asked)) throw filedUnderOtherNumber();
  if (trackIdKind(parcelNumber) === 'track_id' && /^\d{11,12}$/.test(asked) && !namesNumber(parcel, asked)) {
    throw new SchemaError(PROVIDER, 'GLS returned a different shipment');
  }
  return parcel;
}

export function selectGLSParcel(payload: unknown, rawTrackingNumber: string): JsonObject {
  const trackingNumber = normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber);
  const parcels = parcelRows(payload);
  if (parcels.length === 0) throw new GLSSwitzerlandTrackingError();
  // GLS accepts an 11-digit parcel ID or its 12-digit printed form. Its
  // recipient API can return the first 11 digits for the latter (ShipIT docs:
  // https://gls-shipit.gls-group.eu/webservices/5_0_15/doxygen/WS-REST-API/rest_tracking.html).
  // Bind that alias to the exact prefix; never accept an unrelated numeric ID.
  const matching = parcels.filter((parcel) => namesNumber(parcel, trackingNumber));
  if (matching.length === 1) return matching[0]!;
  // A Track ID, eight characters or the six letters of a notification card, is
  // translated by the overview endpoint to its numeric parcel number and is not
  // echoed. A single result is unambiguous, unless it names another Track ID of
  // the same kind: that one is the parcel it belongs to.
  const kind = trackIdKind(trackingNumber);
  if (kind && parcels.length === 1
    && !responseIdentifiers(parcels[0]!).some((identifier) => trackIdKind(identifier) === kind)) return parcels[0]!;
  // GLS can also file a parcel number under the parcel's Track ID alone: the overview answers it with one row that
  // names no number, only that Track ID. A row that names any other number stays another shipment, and the detail
  // asked by the Track ID has to name the number (`selectGLSDetail`).
  if (trackIdUnit(parcels, trackingNumber)) return parcels[0]!;
  if (matching.length > 1) throw new SchemaError(PROVIDER, 'GLS returned an ambiguous shipment');
  // GLS Netherlands' parcel numbers are filed in the overview under another GLS number that does not
  // echo them: its row neither confirms nor rules out the number asked.
  if (NETHERLANDS_NUMBER.test(trackingNumber)) throw filedUnderOtherNumber();
  throw new SchemaError(PROVIDER, 'GLS returned a different shipment');
}

/**
 * Local time policy: the service splits a scan into a `date` and a `time`
 * field, neither carrying an offset, in a list of formats that includes
 * `dd-MMM-yyyy`. They are wall-clock values at the scan facility and are read
 * in Europe/Zurich, but for Finland's, on Finland's clock (`scanZone`); the
 * German folder relabels the result's timezone only.
 * Scans are to the second: one at midnight to the second is a record GLS keeps the day of, its `day`.
 */
function parseEventTime(dateValue: unknown, timeValue: unknown, zone = 'Europe/Zurich'): {
  iso: string;
  timestamp: number;
  day?: string;
} | null {
  const date = text(dateValue, 64);
  const time = text(timeValue, 32);
  const joined = paddedDate(`${date} ${time}`.trim());
  if (!joined) return null;
  let parsed = firstOccurrence(DateTime.fromISO(joined, { zone }));
  if (!parsed.isValid) {
    for (const format of [
      'yyyy-MM-dd HH:mm:ss',
      'yyyy-MM-dd HH:mm',
      'dd-MMM-yyyy HH:mm:ss',
      'dd-MMM-yyyy HH:mm',
      'dd/MM/yyyy HH:mm',
      'dd.MM.yyyy HH:mm',
      'dd/MM/yyyy',
      'dd.MM.yyyy',
    ]) {
      parsed = firstOccurrence(DateTime.fromFormat(joined, format, { zone, locale: 'en' }));
      if (parsed.isValid) break;
    }
  }
  const iso = parsed.toISO({ suppressMilliseconds: true });
  return parsed.isValid && iso ? { iso, timestamp: parsed.toMillis(), ...(time === '00:00:00' ? { day: parsed.toISODate() } : {}) } : null;
}

/**
 * The clock of a scan's facility. GLS in Finland writes its own: read in Switzerland's, a hand-over there came after GLS
 * had listed it. In Portugal GLS keeps Central European time, and nothing settles its other countries off that time.
 */
const scanZone = (raw: JsonObject): string | undefined =>
  isRecord(raw.address) && countryCode(plainText(raw.address.countryName, 80)) === 'FI' ? 'Europe/Helsinki' : undefined;

/**
 * Where a scan was made: the ParcelShop or locker when it names one, its town, with its postcode before it when `postcode`
 * asks for it, and its country. The street is left to the parcel's delivery address.
 */
function scanPlace(raw: JsonObject, postcode = false): string {
  if (!isRecord(raw.address)) return '';
  const { address } = raw;
  const shop = text(address.parcelShopName ?? address.shopName ?? raw.parcelShop, 200);
  const code = postcode && isRecord(address.postalArea) ? plainText(address.postalArea.postalCodeDisplay, 16) : '';
  return [shop, [code, plainText(address.city, 120)].filter(Boolean).join(' '), plainText(address.countryName, 80)]
    .filter(Boolean)
    .join(', ')
    .slice(0, 200);
}

/** An address of the reply: its street and number, then its postcode and town, each part when given. */
function addressLines(address: JsonObject): string[] {
  const area = isRecord(address.postalArea) ? address.postalArea : {};
  return [
    [plainText(address.street1, 120), plainText(address.blockNo1, 20)],
    [plainText(area.postalCodeDisplay, 16), plainText(area.city, 80)],
  ].map((line) => line.filter(Boolean).join(' ')).filter(Boolean);
}

// The signature's value when it names nobody: a mark that there is one, or a filler.
const UNSIGNED = /^(?:true|false|yes|no|signature|signed|n\/?a|[-.\s]*)$/i;

/**
 * The recipient's name and address, which the detail gives as its `DELIVERY` address, and who
 * signed for the parcel. A delivery scan that names its recipient fills in for an address without a name.
 */
function recipientOf(parcel: JsonObject, delivered: boolean): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'signed_by'> {
  const entry = records(parcel.addresses).find((address) => statusCode(address.type) === 'DELIVERY');
  const address = isRecord(entry?.value) ? entry.value : {};
  const name = plainText(address.name1, 120)
    || records(parcel.history).map((scan) => plainText(scan.recipient, 120)).find(Boolean) || '';
  const lines = addressLines(address).join('\n');
  const signature = isRecord(parcel.signature) ? plainText(parcel.signature.value, 120) : '';
  return {
    ...(name ? { receiver_name: name } : {}),
    ...(lines ? { receiver_address: lines } : {}),
    ...(delivered && signature && !UNSIGNED.test(signature) ? { signed_by: signature } : {}),
  };
}

/**
 * The ParcelShop the tracking page prints for the parcel: its name, then its street and town on
 * their own lines when both are given.
 */
function parcelShop(parcel: JsonObject): string | null {
  const address = isRecord(parcel.parcelShop) && isRecord(parcel.parcelShop.address) ? parcel.parcelShop.address : null;
  const name = plainText(address?.name1, 120);
  if (!address || !name) return null;
  const area = isRecord(address.postalArea) ? address.postalArea : {};
  const street = plainText(address.street1, 120);
  const city = plainText(area.city, 80);
  if (!street || !city) return name;
  return `${name}\n${[street, plainText(address.blockNo1, 20)].filter(Boolean).join(' ')}\n${
    [plainText(area.postalCodeDisplay, 16), city].filter(Boolean).join(' ')}`;
}

/** The shop a scan since the parcel last moved names: one named before is the sender's, where the parcel was dropped off. */
function parcelShopName(parcel: JsonObject, newestFirst: readonly ParsedEvent[]): string | null {
  const history = records(parcel.history);
  for (const { sourceIndex } of newestFirst.slice(0, sinceLastMove(newestFirst.map(({ event }) => event)).length)) {
    const name = scanPlace(history[sourceIndex]!);
    if (/parcel.?shop|locker|point relais|paketshop/i.test(name) && name) return name.slice(0, 200);
  }
  return null;
}

function parcelWeight(parcel: JsonObject): number | null {
  for (const info of records(parcel.infos)) {
    const label = text(info.label ?? info.name, 32).toLocaleLowerCase('en-US');
    const value = text(info.value ?? info.text, 32);
    if (!/weight|poids|gewicht/.test(label)) continue;
    const match = /([\d.,]+)\s*kg/i.exec(value);
    if (match) {
      const parsed = Number(match[1]!.replace(',', '.'));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
}

/** The product GLS's page names for the parcel ("Product: BusinessSmallParcel"). */
function productName(parcel: JsonObject): string {
  const product = records(parcel.infos).find((info) => statusCode(info.type) === 'PRODUCT');
  return product ? plainText(product.value, 80) : '';
}

function parseEvents(parcel: JsonObject): ParsedEvent[] {
  const parsed: ParsedEvent[] = [];
  const seen = new Set<string>();
  records(parcel.history).slice(0, MAX_EVENTS_TO_INSPECT).forEach((raw, sourceIndex) => {
    const description = plainText(raw.evtDscr) || plainText(raw.description);
    const time = parseEventTime(raw.date, raw.time, scanZone(raw));
    if (!description || !time) return;
    const location = scanPlace(raw, true);
    const code = text(raw.evtNo ?? raw.code, 32);
    const identity = JSON.stringify([time.iso, location, description, code]);
    if (seen.has(identity)) return;
    seen.add(identity);
    const coded = GLS_STATUSES.get(statusCode(raw.status));
    const classified = coded ?? classifyDescription(description);
    parsed.push({
      sourceIndex,
      coded: coded !== undefined,
      timestamp: time.timestamp,
      status: classified.status,
      event: {
        ...(time.day ? { local_time: time.day } : { time: time.iso }),
        location,
        description,
        stage: classified.stage,
        ...(/^[A-Z0-9._-]{1,32}$/i.test(code) ? { provider_code: code } : {}),
      },
    });
  });
  parsed.sort((left, right) => (
    right.timestamp - left.timestamp || left.sourceIndex - right.sourceIndex
  ));
  // A ParcelShop arrival before any scan of GLS's own is the sender's drop-off: GLS collects the
  // parcel from the shop next. After one, the parcel waits there for its recipient.
  for (const entry of parsed) {
    if (entry.coded || !PARCELSHOP_SCAN.test(entry.event.description ?? '')) continue;
    const carried = parsed.some((other) => other.timestamp < entry.timestamp && other.status !== 'unknown'
      && ['accepted', 'in_transit', 'out_for_delivery', 'failed_attempt', 'customs', 'ready_for_pickup', 'delivered'].includes(other.event.stage ?? '')
      && (other.coded || !PARCELSHOP_SCAN.test(other.event.description ?? '')));
    if (!carried) Object.assign(entry, { status: 'in_transit', event: { ...entry.event, stage: 'accepted' } });
  }
  // Once that drop-off accepted the parcel, GLS collecting it from the shop and handing it on is its first move.
  const dropOff = [...parsed].reverse().find((entry) => !entry.coded && entry.event.stage === 'accepted'
    && PARCELSHOP_SCAN.test(entry.event.description ?? ''));
  for (const entry of parsed) {
    if (dropOff && entry.timestamp > dropOff.timestamp && entry.event.stage === 'accepted') {
      Object.assign(entry, { status: 'in_transit', event: { ...entry.event, stage: 'in_transit' } });
    }
  }
  // The parcel centre's daily rows for a parcel it keeps for its address details are that hold.
  let held = false;
  for (const entry of [...parsed].reverse()) {
    const description = entry.coded ? '' : entry.event.description ?? '';
    if (HELD.test(description)) held = true;
    else if (held && STORED.test(description)) Object.assign(entry, { status: 'exception', event: { ...entry.event, stage: 'exception' } });
    else if (entry.status !== 'unknown') held = false;
  }
  // The note on the vehicle that made a drop keeps the stage of the scan before it: the drop has its own row, the
  // ParcelShop's included, which a delivery the shared rules read in the note would put a step ahead. So do the
  // email about an attempt, beside the attempt's own row, and GLS's paperwork.
  let before: ParsedEvent | undefined;
  for (const entry of [...parsed].reverse()) {
    if (noticeNote(entry.event.description ?? '')) {
      Object.assign(entry, { status: before?.status ?? 'unknown',
        event: { ...entry.event, stage: before?.event.stage ?? 'registered', stage_source: 'none' } });
    }
    before = entry;
  }
  return withoutShorterRows(parsed).slice(0, MAX_EVENTS_TO_RETURN);
}

// GLS writes the two rows of one step at the same second or a few seconds apart.
const FULLER_ROW_MS = 60_000;

/**
 * GLS can record one step twice, in a short sentence and then in one that goes on after it: the arrival at a parcel
 * center and the arrival "and was sorted manually", a collection and the collection "from the ParcelShop". The fuller
 * row stays, with the same place and stage.
 */
function withoutShorterRows(rows: readonly ParsedEvent[]): ParsedEvent[] {
  const sentence = ({ event }: ParsedEvent) => (event.description ?? '').trim().replace(/\.$/, '');
  return rows.filter((row) => !rows.some((other) => other.event.location === row.event.location && other.event.stage === row.event.stage
    && other.timestamp >= row.timestamp && other.timestamp - row.timestamp < FULLER_ROW_MS && sentence(other).startsWith(`${sentence(row)} `)));
}

/**
 * The scans of a parcel GLS flags as a return: from the row that sends it back ("The parcel has been returned to
 * sender.") on, they carry it to its sender, and the delivery is there. Without that row, the newest delivery is.
 */
function markReturnLeg(newestFirst: ParsedEvent[]): void {
  const start = newestFirst.reduce((oldest, { event }, index) => (SENT_BACK.test(event.description ?? '') ? index : oldest), -1);
  const leg = start < 0 ? newestFirst.filter(({ event }) => event.stage === 'delivered').slice(0, 1) : newestFirst.slice(0, start);
  for (const entry of leg) {
    if (entry.event.stage) Object.assign(entry, { status: 'exception', event: { ...entry.event, ...onReturnLeg(entry.event.stage as Stage) } });
  }
}

// A date in the arrival text: "20-Jun-2026", "20/06/2026", "20.06.2026".
const ARRIVAL_DATE = /\b(\d{1,2}[-/.][A-Za-z]{3}|\d{1,2}[-/.]\d{1,2})[-/.](\d{4})\b/;

function arrivalText(parcel: JsonObject): string {
  return isRecord(parcel.arrivalTime) ? plainText(parcel.arrivalTime.value, 128) : '';
}

// The slot after that date: "17-Nov-2026, 11:00 - 12:00".
const ARRIVAL_SLOT = /^\s*,?\s*(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})\b/;

/** The arrival text's window, its last day, and when its slot ends, or its last day without one. */
interface ArrivalEstimate { window: WindowEstimate; day: string; slotEndsAt: number; dayEndsAt: number }

function arrivalDay(value: string) {
  const raw = paddedDate(value);
  for (const format of ['d-MMM-yyyy', 'd/MM/yyyy', 'd.MM.yyyy']) {
    const parsed = firstOccurrence(DateTime.fromFormat(raw, format, { zone: 'Europe/Zurich', locale: 'en' }));
    if (parsed.isValid) return parsed;
  }
  return null;
}

function expectedDelivery(parcel: JsonObject): ArrivalEstimate | null {
  const text = arrivalText(parcel);
  const match = text.match(ARRIVAL_DATE);
  const start = match && arrivalDay(match[0]);
  if (!match || !start) return null;
  const tail = text.slice((match.index ?? 0) + match[0].length).trim();
  const slot = tail.match(ARRIVAL_SLOT);
  const range = tail.match(ARRIVAL_DATE);
  const end = range ? arrivalDay(range[0]) : start;
  // An unrecognized suffix can contain a later bound. Keep the estimate open.
  const dayEndsAt = end && end >= start && (!tail || slot || range)
    ? end.plus({ days: 1 }).startOf('day').toMillis() : Infinity;
  const day = start.toISODate();
  const lastDay = end && end > start ? end.toISODate() : day;
  const clock = (value: string) => `${day} ${value.padStart(5, '0')}`;
  const [opens, closes] = slot && !range ? [clock(slot[1]!), clock(slot[2]!)] : [day, lastDay];
  const slotEnd = firstOccurrence(DateTime.fromFormat(closes, 'yyyy-MM-dd HH:mm', { zone: 'Europe/Zurich' }));
  return { window: windowEstimate(opens, closes), day: lastDay, dayEndsAt,
    slotEndsAt: slotEnd.isValid ? Math.min(slotEnd.toMillis(), dayEndsAt) : dayEndsAt };
}

/** When the overview, which lists no scan, says the parcel was delivered: "15-Dec-2026 at 15:23 o`clock", on the scans' clock. */
function deliveredOn(parcel: JsonObject): string | undefined {
  const [, day, clock] = arrivalText(parcel).match(/^(\d{1,2}-[A-Za-z]{3}-\d{4}) at (\d{1,2}:\d{2})\b/) ?? [];
  return day && clock ? parseEventTime(day, clock)?.iso : undefined;
}

/** A round still out after its slot has ended comes later that day: the day is what is left of the estimate. */
function openEstimate(estimate: ArrivalEstimate, newestScan: string | undefined): WindowEstimate {
  const scannedAt = newestScan ? Date.parse(newestScan) : NaN;
  return scannedAt > estimate.slotEndsAt ? { expected_delivery: estimate.day } : estimate.window;
}

/**
 * GLS keeps showing a slot it has missed. A scan after the slot's end shows the parcel was not delivered in it, and so
 * does a scan after its day while out for delivery: the round can still come later the same day.
 */
function missedArrival(estimate: ArrivalEstimate, newestScan: string | undefined, stage: string | undefined): boolean {
  const scanned = newestScan ? DateTime.fromISO(newestScan, { setZone: true }) : null;
  if (!scanned?.isValid) return false;
  return scanned.toMillis() > (stage === 'out_for_delivery' ? estimate.dayEndsAt : estimate.slotEndsAt);
}

// A day's round left without the parcel: "The parcel is stored in the parcel center to be delivered at a new delivery date."
const POSTPONED_SCAN = /\bto be delivered at a new delivery date\b/i;

/**
 * GLS also keeps showing the slot of a day it has put off. The scan that keeps the parcel at the centre for a new
 * delivery date ends an estimate for that scan's day or earlier, unless the parcel went out on a round after it.
 */
function postponedArrival(estimate: ArrivalEstimate, newestFirst: readonly ParsedEvent[]): boolean {
  const turn = newestFirst.find(({ event }) => event.stage === 'out_for_delivery' || POSTPONED_SCAN.test(event.description ?? ''));
  if (!turn?.event.time || turn.event.stage === 'out_for_delivery') return false;
  return estimate.day <= turn.event.time.slice(0, 10);
}

/** An arrival text with a date the estimate does not read, such as a range whose end is no date. */
function unreadArrival(parcel: JsonObject): Pick<CarrierResult, 'unread_estimates'> {
  const arrival = arrivalText(parcel);
  const dates = arrival.match(new RegExp(ARRIVAL_DATE, 'g')) ?? [];
  return unreadEstimates({ arrivalTime: dates.length > 2 || (dates.length > 1 && dates.some((date) => !arrivalDay(date))) ? arrival : null });
}

export function parseGLSSwitzerlandTrackingResponse(
  payload: unknown,
  rawTrackingNumber: string,
): CarrierResult {
  return parseGLSParcel(selectGLSParcel(payload, rawTrackingNumber));
}

/** One parcel row of a GLS reply, once it is bound to the requested number. */
// The page's pointer, after the status, to the scans it lists below it: a summary shown without them points at nothing.
const withoutPointer = (text: string) => text.replace(/\s*For more information, please see the detailed shipment tracking below\.?$/i, '');

export function parseGLSParcel(parcel: JsonObject): CarrierResult {
  if (!isRecord(parcel.progressBar)) {
    throw new SchemaError(PROVIDER, 'GLS did not return a shipment status');
  }
  const progress = parcel.progressBar;
  const current = records(progress.statusBar).find((entry) => (
    statusCode(entry.imageStatus) === 'CURRENT'
  ));
  const currentCode = statusCode(progress.statusInfo) || statusCode(current?.status);
  const currentMetadata = GLS_STATUSES.get(currentCode);
  const headingText = withoutPointer(plainText(current?.statusText))
    || withoutPointer(plainText(progress.statusText))
    || plainText(current?.imageText);
  const parsedEvents = parseEvents(parcel);
  const goesBack = isReturnParcel(parcel) || currentCode === 'RETURNED';
  if (goesBack) markReturnLeg(parsedEvents);
  const events = parsedEvents.map(({ event }) => event);
  const latestKnownEvent = parsedEvents.find((event) => event.status !== 'unknown');
  // Newest history wording outranks a stale progress-bar heading (locker
  // drops stick at "Delivered" upstream); the event description is the raw
  // status.
  const newestDescription = events[0]?.description ?? (headingText || 'Tracking information received');
  // GLS's heading can also lag its scans the other way: still in transit, on the way to the final parcel center, after
  // the newest scan put the parcel on the day's round ("The parcel is expected to be delivered during the day."), with
  // that round's slot as the arrival. The scan says where the parcel is.
  const onRound = currentMetadata?.stage === 'in_transit' && parsedEvents[0]?.event.stage === 'out_for_delivery';
  // After a round that could not deliver, the driver can leave the parcel at a ParcelShop. The heading still reads
  // "Not delivered", but the newest scan says the parcel is waiting at the shop for its recipient.
  const atShop = currentMetadata?.stage === 'failed_attempt' && parsedEvents[0]?.event.stage === 'ready_for_pickup';
  // The bar has no step for a hold or a missed visit either: it goes on reading the final parcel center while the newest
  // scan says the parcel waits there for address details. A collection called off says nothing of a parcel GLS carries.
  const newestStage = events[0]?.stage;
  const stopped = currentMetadata?.stage === 'in_transit' && (newestStage === 'failed_attempt' || newestStage === 'exception')
    && !COLLECTION_FAILED.test(events[0]?.description ?? '') ? newestStage : undefined;
  const status = goesBack || stopped
    ? 'exception'
    : onRound || atShop ? 'out_for_delivery' : currentMetadata?.status ?? latestKnownEvent?.status ?? 'unknown';
  // GLS's progress bar has no step for the hand-over: once GLS has the parcel its heading reads in transit, while the
  // newest scan, the acceptance, says where the parcel is more precisely. Reading the heading would put the result a
  // step ahead of every scan, also when GLS picked the parcel up from its sender before the hand-over. GLS collecting a
  // parcel from the sender's ParcelShop drop-off reads as transit (parseEvents), so the heading then stands. A problem
  // before the hand-over is a collection that failed at the sender's ("could not be picked up as the customer is on
  // holidays"): the sender's side too.
  const accepting = events[0]?.stage === 'accepted'
    && events.slice(1).every((event) => !event.stage || ['accepted', 'registered', 'exception'].includes(event.stage));
  const headingStage = onRound ? 'out_for_delivery' : atShop ? 'ready_for_pickup'
    : currentMetadata?.stage === 'in_transit' && accepting ? 'accepted' : stopped ?? currentMetadata?.stage;
  // A parcel on its way back is an exception until its delivery, which the heading alone tells without scans.
  const back = latestKnownEvent ? latestKnownEvent.event.stage : currentMetadata?.stage;
  const stage = goesBack
    ? back === 'returned' || back === 'delivered' ? 'returned' : 'exception'
    : headingStage ?? latestKnownEvent?.event.stage ?? 'in_transit';
  // The heading can tell a problem before any scan does ("Not delivered" over the arrival at the parcel center, before the
  // round's own scan): the problem in the heading's words, not in the arrival's.
  const headingAlone = headingText && stage === currentMetadata?.stage && ['failed_attempt', 'exception'].includes(stage)
    && !events.some((event) => event.stage === 'failed_attempt' || event.stage === 'exception');
  // At a ParcelShop the same field holds the moment the parcel came there ("Ready for collection since:").
  const estimate = ['delivered', 'exception'].includes(status) || stage === 'ready_for_pickup' ? null : expectedDelivery(parcel);
  const missed = estimate !== null && (missedArrival(estimate, events[0]?.time ?? undefined, stage) || postponedArrival(estimate, parsedEvents));
  const shop = parcelShop(parcel) ?? parcelShopName(parcel, parsedEvents);
  const weight = parcelWeight(parcel);
  // A parcel on its way back may be the sender's company's.
  const destination = goesBack || stage === 'returned' ? null : destinationCountry(parcel);
  const pickup = stage === 'ready_for_pickup' && shop ? { pickup_point: shop } : {};
  const product = productName(parcel);
  const deliveredAt = status === 'delivered' ? events[0]?.time ?? (events.length ? undefined : deliveredOn(parcel)) : undefined;
  return {
    status,
    canonical_tracking_number: normalizedResponseIdentifier(parcel.tuNo),
    ...(records(parcel.owners).some((owner) => statusCode(owner.type) === 'DELIVERY' && statusCode(owner.code) === 'CH01')
      ? { delivery_carrier: 'swiss-post' as const, delivery_tracking_number: normalizedResponseIdentifier(parcel.tuNo) } : {}),
    current_stage: stage,
    ...(goesBack && stage === 'exception' ? { return_state: 'under_way' as const } : {}),
    last_status_text: headingAlone ? headingText : newestDescription,
    last_update: events[0]?.time ?? null,
    ...(events[0]?.local_time ? { last_update_local: events[0].local_time } : {}),
    ...(missed || !estimate ? { expected_delivery: null } : openEstimate(estimate, events[0]?.time ?? undefined)),
    ...(missed ? { expected_delivery_withdrawn: true as const } : {}),
    ...unreadArrival(parcel),
    timezone: 'Europe/Zurich',
    ...pickup,
    ...(destination ? { destination_country: destination } : {}),
    ...recipientOf(parcel, status === 'delivered'),
    ...(weight != null ? { weight_kg: weight } : {}),
    ...(product ? { service_name: product } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    events,
  };
}

/**
 * The country of the GLS company that delivers the parcel, which the detail names from the pre-advice on by a code
 * that starts with it: `ES01`, `ATNU`.
 */
function destinationCountry(parcel: JsonObject): string | null {
  const code = records(parcel.owners).filter((owner) => statusCode(owner.type) === 'DELIVERY').map((owner) => statusCode(owner.code))[0];
  return code && /^[A-Z]{2}[A-Z0-9]{2}$/.test(code) ? countryCode(code.slice(0, 2)) : null;
}

function ownerCode(parcel: JsonObject): string {
  return records(parcel.owners).reduce((found, owner) => (
    found || (statusCode(owner.type) === 'REQUEST' ? text(owner.code, 32) : '')
  ), '');
}

function pageHeaders(userAgent: string): Record<string, string> {
  return {
    Accept: 'application/json',
    'Accept-Language': 'en-CH,en;q=0.9',
    Origin: 'https://gls-group.eu',
    Referer: `${TRACKING_PAGE}/`,
    'User-Agent': userAgent,
  };
}

export class GLSSwitzerlandTracker {
  readonly timeoutMs: number;
  readonly now: () => number;
  readonly #fetcher: typeof fetch | undefined;
  readonly #userAgent: string;
  readonly #shops: GLSShopDirectory;

  constructor(options: number | GLSSwitzerlandOptions = {}) {
    const { timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now, fetcher, userAgent } = typeof options === 'number'
      ? { timeoutMs: options, now: Date.now, fetcher: undefined, userAgent: undefined }
      : options;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError('GLS Switzerland timeout must be positive');
    }
    this.timeoutMs = timeoutMs;
    this.now = now;
    this.#fetcher = fetcher;
    this.#userAgent = userAgentOf(userAgent);
    this.#shops = new GLSShopDirectory(fetcher, userAgent);
  }

  /** Read in English, the scans worded for a reader of `language` (`glsWorded`). */
  async fetch(rawTrackingNumber: string, rawPostcode = '', context: TrackingContext = {}, language: GLSLanguage | 'en' = 'en'): Promise<CarrierResult> {
    const trackingNumber = normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber);
    // Up to two requests, each with the full request timeout.
    const budget = lookupBudget(context, 2 * this.timeoutMs);
    const overview = await this.request(glsSwitzerlandOverviewApiUrl(trackingNumber, this.now()), budget, GLS_OVERVIEW_NOT_FOUND);
    // Without the postcode the overview's status is the answer. It holds no scans, so a fuller
    // history from another source replaces it; an overview without a status leaves only the
    // postcode to ask for.
    if (!rawPostcode.trim()) {
      const summary = parseGLSSwitzerlandTrackingResponse(overview, trackingNumber);
      if (summary.status === 'unknown') throw new InputRequiredError(PROVIDER, 'postcode', 'GLS shows this parcel only with the recipient postcode');
      return glsWorded(summary.events?.length ? summary : { ...summary, summary_only: true }, language);
    }

    const parcel = selectGLSOverview(overview, trackingNumber);
    const parcelNumber = glsDetailParcelNumber(parcel, trackingNumber);
    if (!parcelNumber) {
      throw new SchemaError(PROVIDER, 'GLS did not return a numeric parcel number');
    }
    let detail: unknown;
    try {
      detail = await this.request(glsSwitzerlandDetailApiUrl(
        parcelNumber,
        rawPostcode,
        this.now(),
        ownerCode(parcel),
      ), budget, GLS_DETAIL_NOT_FOUND, GLS_POSTCODE_MISMATCH);
    } catch (error) {
      return glsWorded(glsWithoutPostcode(glsDetailRefusal(error, parcelNumber, trackingNumber), parseGLSParcel(parcel)), language);
    }
    const detailed = selectGLSDetail(detail, parcelNumber, trackingNumber);
    const result = await withNationalPoint(parseGLSParcel(detailed), rawPostcode, budget,
      { fetcher: this.#fetcher, userAgent: this.#userAgent, signal: context.signal });
    const open = await this.#shops.withHours(result, detailed, { leftMs: budget.remainingMs(), signal: context.signal });
    return glsWorded({ ...open, ...glsDeliveryReference(parseGLSParcel(parcel)) }, language);
  }

  /**
   * Whether GLS knows a number, from the overview alone: no postcode is sent.
   * Only GLS's own not-found reply says it does not; any other failure stays one.
   */
  async recognizes(rawTrackingNumber: string, context: TrackingContext = {}): Promise<boolean> {
    const trackingNumber = normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber);
    const budget = lookupBudget(context, this.timeoutMs);
    const { response, bytes } = await fetchBounded(glsSwitzerlandOverviewApiUrl(trackingNumber, this.now()), {
      signal: budget.signal,
      headers: pageHeaders(this.#userAgent),
    }, {
      provider: 'GLS Switzerland tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      allowHttpError: true,
      ...(this.#fetcher ? { fetcher: this.#fetcher } : {}),
    });
    if (response.status === 404) {
      if (GLS_OVERVIEW_NOT_FOUND.includes(glsLastError(bytes))) return false;
      throw new IndeterminateError(PROVIDER, 'GLS returned HTTP 404 without its own not-found reply', { status: 404 });
    }
    if (!response.ok) throw new UpstreamHttpError('GLS Switzerland tracking', response.status);
    try {
      return parseGLSSwitzerlandTrackingResponse(parseJsonBytes(bytes, PROVIDER), trackingNumber).status !== 'unknown';
    } catch (error) {
      if (error instanceof GLSSwitzerlandTrackingError) return false;
      throw error;
    }
  }

  /**
   * A request that fails to reach GLS, or hangs, is sent once more: the first gets at most half of
   * what is left, so the second fits in the rest.
   */
  private async request(url: string, budget: LookupBudget, notFound: readonly string[], mismatch: readonly string[] = []): Promise<unknown> {
    const { response, bytes } = await withNetworkRetry(budget, (timeoutMs) => fetchBounded(url, {
      signal: budget.signal,
      headers: pageHeaders(this.#userAgent),
    }, {
      provider: 'GLS Switzerland tracking',
      timeoutMs: Math.min(this.timeoutMs, timeoutMs),
      maxBytes: MAX_RESPONSE_BYTES,
      allowHttpError: true,
      ...(this.#fetcher ? { fetcher: this.#fetcher } : {}),
    }));
    // GLS answers a number or postcode it does not match with a 404 carrying its own code. Any other
    // 404 is inconclusive, and a 400 or 403 can be a challenge: neither reads as a missing parcel.
    if (response.status === 404) {
      if (notFound.includes(glsLastError(bytes))) throw new GLSSwitzerlandTrackingError();
      if (mismatch.includes(glsLastError(bytes))) throw glsPostcodeMismatch(PROVIDER);
      throw new IndeterminateError(PROVIDER, 'GLS returned HTTP 404 without its own not-found reply', { status: 404 });
    }
    if (!response.ok) throw new UpstreamHttpError('GLS Switzerland tracking', response.status);
    return parseJsonBytes(bytes, PROVIDER);
  }
}

/** Keep the verified overview's delivery owner when the postcode detail omits it. */
export function glsDeliveryReference(result: CarrierResult): Partial<CarrierResult> {
  return result.delivery_carrier ? { delivery_carrier: result.delivery_carrier, delivery_tracking_number: result.delivery_tracking_number } : {};
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new GLSSwitzerlandTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'gls-ch',
    steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, input.postcode ?? '', context, readerLanguage(input, GLS_LANGUAGES) ?? 'en'),
    recognize: async (number, context) => ({ known: await tracker.recognizes(number, context) }),
  };
};
