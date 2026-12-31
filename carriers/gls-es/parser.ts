import { DateTime } from 'luxon';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from '../../core/catalog/postcode.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InputRequiredError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay } from '../../core/result/pickup.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { languageStageStatus, type ClassifiedWording } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime, firstOccurrence } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { GLS_SPAIN_SENT_ON, GLS_SPAIN_WAY_BACK, glsSpainStage } from './status.js';

export const PROVIDER = 'GLS Spain';

// The service takes a shipment number, a parcel's barcode or the sender's
// reference, all letters and digits.
const NUMBER = /^[A-Z0-9]{5,40}$/;
// The scans that leave the parcel at a GLS point.
const AT_POINT = new Set(['receivedOnParcel', 'deliveredOnParcel']);
const MAX_SCANS = 500;
const MAX_EVENTS = 100;

/** A number as the tracking service takes it: letters and digits, without spaces or dashes. */
export function normalizeGLSSpainNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) {
    throw new InvalidInputError(PROVIDER, 'GLS Spain looks up shipment numbers, parcel barcodes and sender references of letters and digits');
  }
  return number;
}

/** The delivery postcode, which the service asks for with every number. */
export function normalizeGLSSpainPostcode(raw: string | null | undefined): string {
  const postcode = deliveryPostcodeText(raw ?? '');
  if (!postcode) throw new InputRequiredError(PROVIDER, 'postcode', 'GLS Spain requires the delivery postcode');
  if (!DELIVERY_POSTCODE.test(postcode)) throw new InvalidInputError(PROVIDER, 'GLS Spain requires a valid delivery postcode');
  // The service matches a Portuguese postcode only as 9999-999: seven digits
  // without the hyphen, or with a space, are not found.
  const portuguese = /^(\d{4})[ -]?(\d{3})$/.exec(postcode);
  return portuguese ? `${portuguese[1]}-${portuguese[2]}` : postcode;
}

/** An optional text field; an object, array or other non-scalar is a changed reply. */
function text(row: JsonObject, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `GLS Spain returned an invalid ${key}`);
  return typeof value === 'number' ? cleanScalar(value, maxLength) : clean(value, maxLength);
}

/** One scan: its state code, sentence and instant. The reason of an incidence follows its sentence in brackets. */
function scan(row: unknown): CarrierEvent & { description: string; provider_code: string } {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'GLS Spain returned an invalid scan');
  const code = text(row, 'code', 64);
  const description = text(row, 'description');
  if (!code || !description) throw new SchemaError(PROVIDER, 'GLS Spain returned a scan without a state or wording');
  let time: string | undefined;
  if (row.at !== null && row.at !== undefined) {
    // The app reads the clock as an instant and shows it in the reader's zone.
    const at = explicitOffsetTime(row.at);
    if (!at) throw new SchemaError(PROVIDER, 'GLS Spain returned a scan without an offset time');
    time = at.iso;
  }
  const stage = glsSpainStage(code, description);
  // GLS spells the field so.
  const reason = text(row, 'reaseon', 200);
  const noted = /\p{L}/u.test(reason) && !description.toLowerCase().includes(reason.toLowerCase());
  return { ...(time ? { time } : {}), description: noted ? `${description} (${reason})` : description, provider_code: code,
    ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}),
    ...(code === GLS_SPAIN_WAY_BACK ? { return_state: 'under_way' as const } : {}) };
}

/** The shipment's estimated delivery day in Spain; the service sends a day or an instant. */
function estimatedDay(state: JsonObject): string | null {
  const raw = text(state, 'estimatedDeliveryDate', 64);
  if (!raw) return null;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? firstOccurrence(DateTime.fromISO(raw, { zone: 'Europe/Madrid' }))
    : explicitOffsetTime(raw) ? DateTime.fromISO(raw, { setZone: true }).setZone('Europe/Madrid') : null;
  return day?.isValid ? day.toISODate() : null;
}

/**
 * The GLS point the parcel waits at or was collected from, its name then its
 * address, when the scan that left it there names the same point. The reply's
 * point is the destination depot otherwise.
 */
function pickupPoint(found: JsonObject, events: readonly CarrierEvent[], stage: string | undefined): string {
  // The newest scan, or on a delivered parcel the one before its collection.
  const left = stage === 'ready_for_pickup' ? events[0]
    : stage === 'delivered' && events[0]?.stage === 'delivered' ? events[1] : undefined;
  if (!left || !AT_POINT.has(left.provider_code ?? '')) return '';
  const name = isRecord(found.parcelShop) ? text(found.parcelShop, 'name', 120) : '';
  return name && left.description!.toLocaleLowerCase('es').includes(name.toLocaleLowerCase('es'))
    ? [name, streetAddress(found.parcelShop)].filter(Boolean).join('\n') : '';
}

/** The street, then the postcode and town, of the destination or a point, as far as the reply gives them. */
function streetAddress(place: unknown): string {
  const address = isRecord(place) && isRecord(place.address) ? place.address : null;
  if (!address) return '';
  const town = [text(address, 'postalCode', 16), text(address, 'locality', 120)].filter(Boolean).join(' ');
  return [text(address, 'street', 200), town].filter(Boolean).join('\n');
}

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WEEKDAY = /^(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)$/;
/** The number of a weekday from Monday on, -1 for any other word: a line that says more than its days isn't read. */
function weekday(written: string): number {
  const word = written.trim().toLowerCase();
  return WEEKDAY.test(word) ? WEEKDAYS.indexOf(word.slice(0, 3)) : -1;
}

/** The days a line of a point's hours opens with, Monday being 0: "Mon to Fri", "Mon a Sat" as GLS writes it, "Mon, Tue, Thur". */
function namedDays(words: string): number[] | null {
  const span = /^(\p{L}+) (?:to|a) (\p{L}+)$/u.exec(words);
  const [from, until] = span ? [weekday(span[1]!), weekday(span[2]!)] : [-1, -1];
  const days = span ? WEEKDAYS.flatMap((_, day) => (day >= from && day <= until ? [day] : [])) : words.split(',').map(weekday);
  return days.length && !days.includes(-1) && (!span || from >= 0) ? days : null;
}

/**
 * When the point is open, from lines as "Mon to Fri, 10:00 to 14:00 and 17:00 to 20:00". A few points have a line in
 * their own words: such a point has no hours, since that line can change what the others say.
 */
export function glsPointHours(place: unknown, readAt: Date): PickupHours | null {
  if (!isRecord(place) || !Array.isArray(place.schedules)) return null;
  const week: (DayHours | null)[] = WEEKDAYS.map(() => null);
  const told = new Set<number>();
  for (const line of place.schedules) {
    const [, words, times] = /^(\p{L}[\p{L}, ]*), (\d{1,2}:\d{2} to .+)$/u.exec(clean(line, 200)) ?? [];
    const days = words ? namedDays(words) : null;
    if (!days || days.some((day) => told.has(day))) return null;
    const hours = dayHours(times!.split(' and ').map((range) => {
      const [from, until, more] = range.split(' to ');
      return [from, more === undefined ? until : null];
    }));
    for (const day of days) {
      told.add(day);
      week[day] = hours;
    }
  }
  const address = isRecord(place.address) ? place.address : {};
  return pickupHours({ time_zone: pointTimeZone(address.country, cleanScalar(address.postalCode, 16)), read_at: readAt.toISOString(), week });
}

/**
 * The `found` shipment of `POST /expeditions/find`. The service looked the
 * whole number up with the postcode; the reply names the shipment it
 * resolved, which may hold the number as a parcel barcode or reference it does
 * not echo. The sender's name, the destination's name and address, who received
 * a delivered parcel, the scans' reasons and the point's address, PIN and
 * hours are read; anyone's phone or e-mail, the receiver's document and the
 * point's QR code are not.
 */
export function parseGLSSpain(payload: unknown, raw: string, readAt = new Date()): CarrierResult {
  const number = normalizeGLSSpainNumber(raw);
  const found = isRecord(payload) && isRecord(payload.found) ? payload.found : null;
  if (!found) throw new SchemaError(PROVIDER, 'GLS Spain returned an unexpected reply');
  const shipment = text(found, 'expeditionCode', 40);
  if (!/^\d{1,20}$/.test(shipment)) throw new SchemaError(PROVIDER, 'GLS Spain returned a shipment without its number');
  if (!isRecord(found.state)) throw new SchemaError(PROVIDER, 'GLS Spain returned a shipment without its state');
  const state = found.state;
  const stateCode = text(state, 'code', 64);
  const stateText = text(state, 'description');
  if (!stateCode) throw new SchemaError(PROVIDER, 'GLS Spain returned a shipment without its state');
  const rows = found.tracking ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'GLS Spain returned an invalid scan list');

  // The reply lists the scans newest first, but those of one minute oldest first: the depot's scan
  // above the round that leaves it, an absence above the redirect to a GLS Point it led to.
  const listed: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const event = scan(row);
    const key = JSON.stringify([event.time, event.provider_code, event.description]);
    if (seen.has(key)) continue;
    seen.add(key);
    listed.push(event);
  }
  const events: CarrierEvent[] = [];
  for (let start = 0; start < listed.length;) {
    let end = start + 1;
    while (listed[start]!.time && end < listed.length && listed[end]!.time === listed[start]!.time) end += 1;
    events.push(...listed.slice(start, end).reverse());
    start = end;
  }
  // The delivering agency's town, on the parcel's last arrival there and the rounds since: one before a parcel was sent
  // on can be another agency's, and so can every scan of one that goes back.
  const agency = isRecord(found.agency) && isRecord(found.agency.address) ? found.agency.address : null;
  const town = agency ? text(agency, 'locality', 120) : '';
  if (town && !events.some((event) => event.provider_code === GLS_SPAIN_WAY_BACK)) {
    const location = `${town}, ${countryCode(agency!.country) ?? 'ES'}`;
    for (const event of events) {
      const arrival = event.provider_code === 'onTransit' && /^at delivery agency$/i.test(event.description!);
      if (arrival || event.stage === 'out_for_delivery') event.location = location;
      if (arrival || event.provider_code === GLS_SPAIN_SENT_ON) break;
    }
  }
  const newest = events[0];
  // The shipment's state is what the app heads its page with; the newest scan
  // of the same state reads the same, with its sentence. A state only older
  // scans carry is behind the newest scan, which heads the result: an incidence
  // stays the state after the parcel that missed its delivery agency reaches it.
  const behind = newest?.provider_code !== stateCode && events.slice(1).some((event) => event.provider_code === stateCode);
  const current: ClassifiedWording | null = newest?.stage && (newest.provider_code === stateCode || behind)
    ? { stage: newest.stage as ClassifiedWording['stage'], source: newest.stage_source! }
    : glsSpainStage(stateCode, stateText);
  const stage = current?.stage;
  const goesBack = stateCode === GLS_SPAIN_WAY_BACK && !behind;
  const delivered = stage === 'delivered' ? events.find((event) => event.stage === 'delivered')?.time : undefined;
  const point = pickupPoint(found, events, stage);
  const hours = point && stage === 'ready_for_pickup' ? glsPointHours(found.parcelShop, readAt) : null;
  const weight = isRecord(found.attributes) ? found.attributes.weight : undefined;
  const sender = isRecord(found.sender) ? text(found.sender, 'name', 160) : '';
  const destination = isRecord(found.destination) ? found.destination : {};
  const address = streetAddress(destination);
  const receiver = text(destination, 'name', 160);
  const note = text(destination, 'notes', 300);
  const country = isRecord(destination.address) ? countryCode(destination.address.country) : null;
  const receivedBy = stage === 'delivered' ? text(state, 'receiverName', 160) : '';
  // The page draws the PIN only while the parcel waits at the point.
  const pin = stage === 'ready_for_pickup' && isRecord(state.parcelShop) ? text(state.parcelShop, 'pin', 32) : '';
  const lastText = newest?.description ?? stateText;
  if (!lastText) throw new SchemaError(PROVIDER, 'GLS Spain returned a shipment without wording');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: lastText,
    last_update: newest?.time ?? null,
    expected_delivery: stage && !goesBack && !['delivered', 'returned'].includes(stage) ? estimatedDay(state) : null,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...collectByDay(stage, state.parcelShopExpirationDate),
    ...(typeof weight === 'number' && Number.isFinite(weight) && weight > 0 && weight <= 10_000 ? { weight_kg: weight } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(receivedBy ? { signed_by: receivedBy } : {}),
    ...(note ? { delivery_note: note } : {}),
    ...(pin ? { pickup_code: pin } : {}),
    ...(shipment !== number ? { canonical_tracking_number: shipment } : {}),
    ...(events.length ? {} : { provider_code: stateCode, summary_only: true }),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

/**
 * The service's reply to a lookup. A 404 with its own not-found error is the
 * only missing shipment: no shipment has the number with that postcode. Any
 * other error reply leaves the answer open.
 */
export function parseGLSSpainReply(status: number, payload: unknown, raw: string): CarrierResult {
  const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
  if (status === 404) {
    if (error?.name === 'NotFoundError' && error.details === 'notFound' && !('found' in (payload as JsonObject))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'GLS Spain answered with an error instead of the shipment');
  }
  if (error) throw new IndeterminateError(PROVIDER, 'GLS Spain answered with an error instead of the shipment');
  return parseGLSSpain(payload, raw);
}
