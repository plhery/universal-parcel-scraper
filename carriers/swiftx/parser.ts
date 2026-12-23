import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InputRequiredError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { swiftxReturning, swiftxStage } from './status.js';

export const PROVIDER = 'SwiftX';
/** The tracking page's GraphQL endpoint, which it asks once per lookup. */
export const SWIFTX_API = 'https://swiftx-express.com/api/graphql';
// A reply with a few dozen scans is a few kilobytes.
export const SWIFTX_MAX_BYTES = 1_000_000;

const MAX_ROWS = 500;
const MAX_EVENTS = 200;
// The tracker's only notice for a number it does not know.
const NOT_FOUND = 'Order not found.';
// "DELIVERED", or "station_inbound" for the parcels a partner's system files.
const CODE = /^[A-Za-z][A-Za-z0-9_]{1,63}$/;
// Its answer, for any number, to a query sent without the page's own verification.
const VERIFICATION = 'Verification required.';
// The batch's own code for a query whose verification token was missing or refused.
const VERIFICATION_CODES = new Set(['HUMAN_VERIFICATION_REQUIRED', 'SLIDER_VERIFICATION_FAILED']);
// "2026-01-13 09:04:05", the scan site's wall clock.
const STAMP = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// "GMT-07:00" or "GMT-7:00", the scan site's offset at that time.
const OFFSET = /^GMT([+-])(\d{1,2}):(\d{2})$/;
// Rows at the recipient's door, whose place is the recipient's.
const AT_DOOR = new Set(['DELIVERED', 'DELIVERY_FAILED', 'DELIVERY_ATTEMPT']);
// Pickup and return rows, whose place is the shipper's.
const AT_SHIPPER = new Set(['PICKUP_FAILED', 'RETURN_RECEIVED']);
// SwiftX's own sites: "LAX HUB", "SFO STATION", "EWR_DCA Warehouse".
const SITE = /(?:^|[\s_])(?:HUB|STATION|WAREHOUSE)$/i;
// The help line that ends a failed-delivery note, with SwiftX's phone and email.
const HELP = /[\s,]*\bfor assistance\b.*$/i;
const EMAIL = /\S+@\S+/;

/** The tracker takes SwiftX's own numbers: SWX and eighteen digits. */
export function normalizeSwiftxNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (/^SWX\d{18}$/.test(number)) return number;
  throw new InvalidInputError(PROVIDER, 'SwiftX tracks SWX and eighteen digits');
}

/** The public tracking page, which looks the number up itself. */
export function swiftxTrackingUrl(raw: string): string {
  return `https://swiftx-express.com/track?trackingNumber=${normalizeSwiftxNumber(raw)}`;
}

/**
 * The recipient's phone digits a lookup was given: the last four, as the
 * tracker's own field takes them. Error messages never repeat them.
 */
export function swiftxPhoneDigits(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const digits = typeof raw === 'string' ? raw.trim() : undefined;
  if (digits === '') return undefined;
  if (digits !== undefined && /^\d{4}$/.test(digits)) return digits;
  throw new InvalidInputError(PROVIDER, 'SwiftX takes the last four digits of the recipient\'s phone');
}

/**
 * How a reply relates to the recipient's phone digits: the page sent them
 * with its query, or the lookup had them and the page did not send them.
 */
export type SwiftxPhoneCheck = 'submitted' | 'unsent';

/** The scan's wall clock with the offset the row gives for it. */
function scanTime(stamp: unknown, offset: unknown): { iso: string; timestamp: number } {
  const wall = STAMP.exec(clean(stamp, 32));
  const zone = OFFSET.exec(clean(offset, 16));
  const hours = Number(zone?.[2]);
  const minutes = Number(zone?.[3]);
  if (!wall || !zone || hours > 14 || minutes > 59) throw new SchemaError(PROVIDER, 'SwiftX returned an invalid scan clock');
  const parsed = explicitOffsetTime(`${wall[1]}T${wall[2]}${zone[1]}${zone[2]!.padStart(2, '0')}:${zone[3]}`);
  if (!parsed) throw new SchemaError(PROVIDER, 'SwiftX returned an invalid scan clock');
  return parsed;
}

/**
 * The scan's wording on one line. A failed delivery adds the driver's note on
 * a second line and ends it with SwiftX's help line, which is left out; some
 * rows come in quotes. A phone number the driver writes stays in the note.
 */
export function swiftxWording(raw: unknown): string {
  let text = clean(raw, 2000);
  if (text.length > 1 && text.startsWith('"') && text.endsWith('"')) text = clean(text.slice(1, -1), 2000);
  text = text.replace(HELP, '');
  const email = EMAIL.exec(text);
  if (email) text = text.slice(0, email.index);
  return clean(text.replace(/[\s,;:]+$/, ''), 500);
}

const postcodeOf = (row: Record<string, unknown>): string => {
  const postcode = clean(row.postalCode, 16);
  return /^[A-Z0-9 -]{3,10}$/i.test(postcode) ? postcode : '';
};

/** The town, state and postcode of a scan at a SwiftX site or at the recipient's door. The site's name is not read. */
function scanPlace(row: Record<string, unknown>, given: string): string {
  const code = given.toUpperCase();
  if (AT_SHIPPER.has(code) || (!AT_DOOR.has(code) && !SITE.test(clean(row.location, 200)))) return '';
  const town = clean(row.cityUppercase, 100);
  const state = clean(row.iso3166Sc, 8);
  if (!/^[A-Z][A-Z .'-]{0,60}[A-Z.]$/.test(town) || town === 'SYSTEM') return '';
  return [town, /^[A-Z]{2}$/.test(state) ? state : '', postcodeOf(row)].filter(Boolean).join(', ');
}

/** The recipient's town, state and postcode, as a row at their door gives them. */
function doorPlace(row: Record<string, unknown>, code: string): string {
  if (!AT_DOOR.has(code.toUpperCase())) return '';
  const town = clean(row.cityUppercase, 100);
  const state = clean(row.iso3166Sc, 8);
  const area = [/^[A-Z]{2}$/.test(state) ? state : '', postcodeOf(row)].filter(Boolean).join(' ');
  return [/\p{L}/u.test(town) ? town : '', area].filter(Boolean).join(', ');
}

/** The recipient's country, as a row at their door gives it beside the town; a return row's is the shipper's. */
function doorCountry(row: Record<string, unknown>, code: string): string {
  const country = AT_DOOR.has(code.toUpperCase()) ? clean(row.iso3166Cc, 8) : '';
  return countryCode(country) === country ? country : '';
}

/**
 * What the page shows until the last four digits of the recipient's phone are given: the newest scan with its own
 * clock and offset, and two older ones without theirs. The newest alone is an answer, with the rest of the history
 * left out; a newest scan that moves nothing keeps the stage of the listed one before it. A summary without a dated
 * scan is no answer.
 */
function parseSummary(info: Record<string, unknown>, readAt: number): CarrierResult | undefined {
  const rows = (Array.isArray(info.basicEventList) ? info.basicEventList.slice(0, MAX_ROWS) : [])
    .filter(isRecord).map((row) => ({ code: clean(row.event, 64), description: swiftxWording(row.description) }));
  const newest = rows[0];
  if (!newest?.description || !CODE.test(newest.code) || !info.statusUpdatedAt) return undefined;
  const time = scanTime(info.statusUpdatedAt, info.statusUpdatedGmtOffset);
  if (time.timestamp > readAt) return undefined;
  const staged = rows.map((row) => ({ row, classified: swiftxStage(row.code, row.description) }))
    .find(({ classified }) => classified !== 'quiet');
  const classified = staged?.classified === 'quiet' ? null : staged?.classified;
  const own = staged?.row === newest ? classified : null;
  return {
    status: classified ? languageStageStatus(classified.stage) : 'unknown',
    ...(classified ? { current_stage: classified.stage, current_stage_source: classified.source } : {}),
    last_status_text: newest.description,
    last_update: time.iso,
    ...(own?.stage === 'delivered' ? { delivered_at: time.iso } : {}),
    events: [{ time: time.iso, description: newest.description, provider_code: newest.code,
      ...(own ? { stage: own.stage, stage_source: own.source } : {}),
      ...(swiftxReturning(newest.code) ? { return_state: 'under_way' as const } : {}) }],
    history_truncated: true,
  };
}

interface Row { event: CarrierEvent & { time: string; description: string; provider_code: string }; timestamp: number; index: number; door: string; country: string }

/**
 * The tracker's reply for one number, read at `readAt`. Only a reply naming
 * the whole number counts, and only the tracker's own notice for it is a
 * missing parcel. `phone` says whether the reply answers the recipient's
 * phone digits.
 */
export function parseSwiftx(payload: unknown, raw: string, readAt = Date.now(), phone?: SwiftxPhoneCheck): CarrierResult {
  const number = normalizeSwiftxNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER);
  if (payload.errors !== undefined && payload.errors !== null) throw new IndeterminateError(PROVIDER, 'SwiftX answered its tracking query with an error');
  // The page asks for its one number as a batch: one answer for the batch, one result per number.
  const batch = isRecord(payload.data) ? payload.data.getOfficialWebsiteTrackingInfoBatch : undefined;
  if (!isRecord(batch) || typeof batch.success !== 'boolean') throw new SchemaError(PROVIDER);
  if (!batch.success) {
    if (VERIFICATION_CODES.has(String(batch.errorCode))) throw new ChallengeError(PROVIDER, 'SwiftX asked for its tracking page\'s verification');
    throw new IndeterminateError(PROVIDER, 'SwiftX did not answer for the shipment');
  }
  if (!Array.isArray(batch.results) || batch.results.length !== 1) throw new SchemaError(PROVIDER, 'SwiftX returned another set of shipments');
  const info: unknown = batch.results[0];
  if (!isRecord(info) || typeof info.success !== 'boolean') throw new SchemaError(PROVIDER);
  if (clean(info.trackingNo, 64).toUpperCase() !== number) throw new SchemaError(PROVIDER, 'SwiftX returned a different shipment');
  const list = info.trackingEventList;
  const withheld = list === null || (Array.isArray(list) && list.length === 0);
  // The summary the page shows until the last four digits of the recipient's phone are given.
  if (info.success && info.unlockStatus === 'BASIC' && (withheld || phone === 'submitted')) {
    if (phone === 'submitted') {
      // The page's own words: "We couldn't verify right now", as against "Digits don't match".
      if (info.phoneCheckFailed === true) throw new IndeterminateError(PROVIDER, 'SwiftX could not check the recipient\'s phone digits');
      throw new InputRequiredError(PROVIDER, 'phoneDigits', 'SwiftX did not accept the last four digits of the recipient\'s phone',
        { reason: 'parcel_found' });
    }
    if (phone === 'unsent') throw new TransportError(PROVIDER, 'SwiftX\'s tracking page did not take the recipient\'s phone digits');
    const summary = parseSummary(info, readAt);
    if (summary) return summary;
    throw new InputRequiredError(PROVIDER, 'phoneDigits', 'SwiftX shows its scans only with the last four digits of the recipient\'s phone',
      { reason: 'parcel_found' });
  }
  // A parcel SwiftX holds no phone for: the page shows the same summary, with no field, and sends the reader to the seller.
  if (info.success && info.unlockStatus === 'NO_PHONE' && withheld) {
    const summary = parseSummary(info, readAt);
    if (summary) return summary;
    throw new NoHistoryError(PROVIDER, 'SwiftX shows only a summary for a parcel it holds no recipient phone for', { reason: 'listed' });
  }
  if (!info.success) {
    if (info.message === NOT_FOUND && (list === null || (Array.isArray(list) && list.length === 0))) throw new NotFoundError(PROVIDER);
    if (info.message === VERIFICATION) throw new ChallengeError(PROVIDER, 'SwiftX asked for its tracking page\'s verification');
    throw new IndeterminateError(PROVIDER, 'SwiftX did not answer for the shipment');
  }
  if (!Array.isArray(list) || list.length > MAX_ROWS) throw new SchemaError(PROVIDER);
  const seen = new Set<string>();
  const rows: Row[] = [];
  list.forEach((item, index) => {
    if (!isRecord(item)) throw new SchemaError(PROVIDER);
    const code = clean(item.event, 64);
    const description = swiftxWording(item.description);
    if (!CODE.test(code) || !description) throw new SchemaError(PROVIDER, 'SwiftX returned an unreadable scan');
    const time = scanTime(item.localTime, item.localGmtOffset);
    // A scan stamped after the reply was read has not happened yet.
    if (time.timestamp > readAt) return;
    const location = scanPlace(item, code);
    const event = { time: time.iso, description, ...(location ? { location } : {}), provider_code: code };
    const key = JSON.stringify(event);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ event, timestamp: time.timestamp, index, door: doorPlace(item, code), country: doorCountry(item, code) });
  });
  // Newest first, as the tracker lists them; equal clocks keep its order.
  rows.sort((left, right) => right.timestamp - left.timestamp || left.index - right.index);
  const newest = rows[0];
  if (!newest) throw new NoHistoryError(PROVIDER);

  // Oldest first, so a scan that moves nothing keeps the stage before it.
  let decider: Row | undefined;
  for (const row of [...rows].reverse()) {
    const classified = swiftxStage(row.event.provider_code, row.event.description);
    if (!classified || classified === 'quiet') continue;
    Object.assign(row.event, { stage: classified.stage, stage_source: classified.source,
      ...(swiftxReturning(row.event.provider_code) ? { return_state: 'under_way' } : {}) });
    decider = row;
  }
  const stage = decider?.event.stage as Stage | undefined;
  const events = rows.map((row) => row.event);
  const address = rows.find((row) => row.door)?.door;
  const country = rows.find((row) => row.country)?.country;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: decider!.event.stage_source } : {}),
    last_status_text: newest.event.description,
    last_update: newest.event.time,
    ...(stage === 'delivered' && decider!.event.provider_code === 'DELIVERED' ? { delivered_at: decider!.event.time } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(address ? { receiver_address: address } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS || info.unlockStatus === 'BASIC' ? { history_truncated: true } : {}),
  };
}
