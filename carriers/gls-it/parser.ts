import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { glsItalyLabelShipment } from '../../core/detection/gls.js';
import { returnedTrackingNumber } from '../../core/detection/returned.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { languageStageStatus, type ClassifiedWording } from '../../core/status/index.js';
import { countryCode, zonedTime } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { glsItalyAgreedDay, glsItalyEnglish, glsItalyPlannedDelivery, glsItalyRailStage, glsItalyScanStage, glsItalySentence, withGLSItalyNote, type GLSItalyLocale } from './status.js';

export const PROVIDER = 'GLS Italy';
const ZONE = 'Europe/Rome';

// A national shipment number: the sending depot's two characters, a letter and
// a letter or digit, then at most nine digits, as the tracker's form asks.
const NUMBER = /^[A-Z][A-Z0-9]\d{1,9}$/;
// The tracker's notice for a number it does not know, in English and Italian.
const ABSENT = /^(?:Unfortunately there are no results\.|Non sono stati trovati risultati\.)/;
// The note of a parcel left at a GLS Point: "Shop - Street 1 - 00100 - TOWN - (RM)". A postcode loses its leading zeros.
const POINT_NOTE = /^(.+?) - (.+) - (\d{3,5}) - (.+?)(?: - \((\p{L}{2})\))?$/u;
// The scans the depot of the parcel's destination makes.
const AT_DESTINATION: ReadonlySet<string> = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);
// The scans before a delivery or a wait at a point: past them stands an earlier one, with another person's or shop's note.
const ON_THE_ROAD: ReadonlySet<string> = new Set(['in_transit', 'out_for_delivery', 'failed_attempt', 'returned']);
const MAX_ROWS = 50;
const MAX_SCANS = 500;
const MAX_EVENTS = 100;

/**
 * A national shipment number as GLS Italy's tracker takes it: depot code and digits, without the space.
 * A label's barcode gives the shipment number it starts with.
 */
export function normalizeGLSItalyNumber(raw: string): string {
  const typed = normalizeTrackingNumber(raw);
  const number = glsItalyLabelShipment(typed) ?? typed;
  if (!NUMBER.test(number)) {
    throw new InvalidInputError(PROVIDER, 'GLS Italy tracks national shipment numbers: a two-character depot code and up to nine digits');
  }
  return number;
}

function records(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function shipmentNumber(row: JsonObject): string {
  return typeof row.tuNo === 'string' ? returnedTrackingNumber(row.tuNo) : '';
}

/** The row's one reference of this type, as a whole identifier. */
function reference(row: JsonObject, type: string): string {
  const found = records(row.references).filter((entry) => entry.type === type);
  return found.length === 1 ? returnedTrackingNumber(found[0]!.value) : '';
}

/**
 * The national number a row is for. A parcel that also has a GLS international
 * parcel number is listed under it, the row repeats it as its international
 * reference, and the national number is the row's parcel number (UNITNO).
 */
function nationalNumber(row: JsonObject): string {
  const listed = shipmentNumber(row);
  return /^\d{11,12}$/.test(listed) && reference(row, 'RifInternazionale') === listed ? reference(row, 'UNITNO') : listed;
}

/** The row's own count of parcels: the first row of a several-row reply is the shipment the page shows above its parcels. */
function isShipmentOverview(row: JsonObject): boolean {
  return records(row.infos).some((info) => info.type === 'TOTALAMOUNT');
}

/**
 * The reply's row for the requested shipment. A shipment of one parcel comes
 * back as one row; the page reads a reply of several rows as the shipment
 * first, then its parcels.
 */
function shipmentRow(rows: JsonObject[], number: string): JsonObject {
  const matching = rows.filter((row) => nationalNumber(row) === number);
  if (rows.length > 1 && matching[0] === rows[0] && isShipmentOverview(rows[0]!)) return rows[0]!;
  if (matching.length === 1) return matching[0]!;
  throw new SchemaError(PROVIDER, matching.length ? 'GLS Italy returned an ambiguous shipment' : 'GLS Italy returned a different shipment');
}

/**
 * A scan's clock, from its separate date and time. The national search writes
 * every timed scan in Italian time, a depot's abroad on a parcel sent on to
 * another GLS country too. A scan with only a date, and an hour the clocks skip,
 * keep the reply's digits as a local clock.
 */
function scanClock(row: JsonObject): { time: string } | { local_time: string } {
  const date = typeof row.date === 'string' ? row.date.trim() : '';
  // A scan without a clock carries an empty time.
  const time = typeof row.time === 'string' ? row.time.trim() : row.time ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (time !== '' && !(typeof time === 'string' && /^\d{2}:\d{2}(?::\d{2})?$/.test(time)))) {
    throw new SchemaError(PROVIDER, 'GLS Italy returned an invalid scan clock');
  }
  // UTC only checks the calendar and clock fields; no offset is assigned.
  const parsed = DateTime.fromISO(time ? `${date}T${time}` : date, { zone: 'UTC' });
  if (!parsed.isValid) throw new SchemaError(PROVIDER, 'GLS Italy returned an invalid scan clock');
  if (!time) return { local_time: date };
  const local = parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss");
  const zoned = zonedTime(local, "yyyy-MM-dd'T'HH:mm:ss", ZONE);
  return zoned?.iso.startsWith(local) ? { time: zoned.iso } : { local_time: local };
}

/** The shipment's weight as the page prints it ("0,8 Kg"), a parcel sent abroad with a point ("0.80 kg"). */
function weight(row: JsonObject): number | null {
  const info = records(row.infos).find((entry) => entry.type === 'WEIGHT');
  const match = /^(\d{1,5}(?:,\d{1,3}|\.\d{1,2})?) ?kg$/i.exec(clean(info?.value, 32));
  const kilograms = match ? Number(match[1]!.replace(',', '.')) : Number.NaN;
  return Number.isFinite(kilograms) && kilograms > 0 ? kilograms : null;
}

/** The GLS Point a parcel was left at, from the note beside its scan: its name, its street and its postcode and town. */
function pickupPoint(note: string): string {
  const [, name, street, postcode, town, province] = POINT_NOTE.exec(note) ?? [];
  return name ? `${name}\n${street}\n${postcode!.padStart(5, '0')} ${town}${province ? ` (${province})` : ''}` : '';
}

// A phone number: nine digits or more, spaced or not. A shipment's number has its depot's letters before them.
const PHONE = /(?<![A-Z0-9])\+?\d(?:[ ./-]?\d){8,}/i;

/**
 * Why a delivery failed or the shipment is held, as the depot notes it beside the scan ("Via inesistente"), and the
 * number a return goes on under. A masked name or a phone is left out.
 */
function reasonNote(scan: JsonObject, stage: string | undefined): string {
  if (stage !== 'failed_attempt' && stage !== 'exception' && stage !== 'returned') return '';
  const note = textFromHtml(scan.note, 160);
  return /\p{L}/u.test(note) && !note.includes('*') && !PHONE.test(note) ? note : '';
}

/** The consignee's postcode, town and province, the last two as the reply's delivery address names them ("Town - PR"). */
function consigneeTown(row: JsonObject): string {
  const delivery = records(row.addresses).find((address) => address.type === 'DELIVERY');
  const postcode = /^(?!0{5})\d{5}$/.exec(clean(row.postalCode, 16))?.[0];
  return [postcode, delivery && isRecord(delivery.value) ? textFromHtml(delivery.value.name1, 160) : ''].filter(Boolean).join(' ');
}

/** A scan's sentence in the locale asked for, when the tracker answered with the other locale's. */
function scanSentence(scan: JsonObject, locale: GLSItalyLocale): string {
  return glsItalySentence(textFromHtml(scan.evtDscr, 500), locale);
}

/** A sentence in English, to recognise a scan whichever locale wrote it. */
const inEnglish = (sentence: string): string => glsItalyEnglish(sentence) ?? sentence;

/** The town of the depot, the hub or the delivery; the street and the note are not read. */
function scanPlace(scan: JsonObject): string {
  return isRecord(scan.address) ? textFromHtml(scan.address.city, 120) : '';
}

/**
 * The international hub scans a parcel it sends abroad twice at one clock, "Forwarded abroad" and
 * "Shipment in transit.". Its "Forwarded abroad" can carry the day after the sending depot's
 * departure instead, before the parcel was even handed over to GLS: it takes the day of the
 * in-transit scan at its place and clock, when one day is given there.
 */
function forwardedDays(history: unknown[], locale: GLSItalyLocale): Map<string, string> {
  const days = new Map<string, Set<string>>();
  for (const scan of history) {
    if (!isRecord(scan) || typeof scan.date !== 'string' || typeof scan.time !== 'string' || !scan.time.trim()) continue;
    if (inEnglish(scanSentence(scan, locale)) !== 'Shipment in transit.') continue;
    const key = JSON.stringify([scanPlace(scan), scan.time.trim()]);
    days.set(key, (days.get(key) ?? new Set<string>()).add(scan.date.trim()));
  }
  return new Map([...days].filter(([, dates]) => dates.size === 1).map(([key, dates]) => [key, [...dates][0]!]));
}

/**
 * The tracker's reply for one national shipment: its scans, newest first as
 * the page lists them, each with its sentence, town and wall clock, the
 * consignee's postcode and town, the point it was left at and who signed. The depots, the sender's town, the
 * departure date and the customer's references are never read. The reply is in the
 * locale it was asked in, English unless Italian was asked.
 */
export function parseGLSItaly(payload: unknown, raw: string, locale: GLSItalyLocale = 'en'): CarrierResult {
  const number = normalizeGLSItalyNumber(raw);
  // A label's barcode was asked: the shipment number is the carrier's own.
  const labelled = number !== normalizeTrackingNumber(raw);
  if (!isRecord(payload) || !Array.isArray(payload.tuStatus)) throw new SchemaError(PROVIDER, 'GLS Italy returned an invalid tracking reply');
  if (payload.tuStatus.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'GLS Italy returned too many shipments');
  const rows = records(payload.tuStatus);
  if (!rows.length) throw new IndeterminateError(PROVIDER, 'GLS Italy returned no shipment');
  const row = shipmentRow(rows, number);
  if (!Array.isArray(row.history) || row.history.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'GLS Italy returned an invalid scan list');
  if (!row.history.length) throw new NoHistoryError(PROVIDER);

  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  // The note beside the newest delivery: the masked name of who took it.
  let deliveryNote = '';
  // The note beside the newest scan that leaves the parcel at a point.
  let point = '';
  let arrived = false;
  let earlierRound = false;
  // The day agreed with the recipient, in the newest scan's note.
  let agreed: string | null = null;
  // The country of the newest round, which only a parcel sent abroad names.
  let destination: string | null = null;
  const forwarded = forwardedDays(row.history, locale);
  for (const scan of row.history) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, 'GLS Italy returned an invalid scan');
    // A sentence in the other locale shows the asked locale's.
    const sentence = scanSentence(scan, locale);
    if (!sentence) throw new SchemaError(PROVIDER, 'GLS Italy returned a scan without wording');
    const location = scanPlace(scan);
    const day = inEnglish(sentence) === 'Forwarded abroad' && typeof scan.time === 'string'
      ? forwarded.get(JSON.stringify([location, scan.time.trim()])) : undefined;
    const clock = scanClock(day ? { ...scan, date: day } : scan);
    const key = JSON.stringify([clock, sentence, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = glsItalyScanStage(sentence);
    const description = withGLSItalyNote(sentence, reasonNote(scan, stage?.stage));
    if (stage?.stage === 'delivered' || stage?.stage === 'ready_for_pickup') arrived = true;
    else if (arrived && stage && ON_THE_ROAD.has(stage.stage)) earlierRound = true;
    if (!earlierRound && !deliveryNote && stage?.stage === 'delivered') deliveryNote = textFromHtml(scan.note, 160);
    if (!earlierRound && !point && stage?.stage === 'ready_for_pickup') point = pickupPoint(textFromHtml(scan.note, 300));
    if (!destination && stage && AT_DESTINATION.has(stage.stage) && isRecord(scan.address)) destination = countryCode(scan.address.countryCode);
    if (!events.length) agreed = glsItalyAgreedDay(textFromHtml(scan.note, 160), Object.values(clock)[0]!.slice(0, 10));
    events.push({ ...clock, description, ...(location ? { location } : {}),
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) });
  }
  const latest = events[0]!;
  const progress = isRecord(row.progressBar) ? row.progressBar : {};
  const rail = typeof progress.statusInfo === 'string' ? glsItalyRailStage(progress.statusInfo.trim()) : undefined;
  // GLS's return flag outranks any forward step. Otherwise the newest scan
  // says where the parcel is, and the rail stands in when its sentence says
  // nothing the map or the shared rules read.
  const current: ClassifiedWording | null = progress.retourFlag === true ? { stage: 'returned', source: 'carrier_map' }
    : latest.stage ? { stage: latest.stage as ClassifiedWording['stage'], source: latest.stage_source! }
      : rail ? { stage: rail, source: 'carrier_map' } : null;
  const planned = current?.stage === 'in_transit' ? glsItalyPlannedDelivery(latest.description!, (latest.local_time ?? latest.time!).slice(0, 10)) : null;
  const kilograms = weight(row);
  // The GLS network's own number of a parcel sent abroad.
  const international = reference(row, 'RifInternazionale');
  const town = consigneeTown(row);
  // Who signed, masked as the page shows them: the shipment's signature, which the page can keep
  // behind the consignee's postcode (`validate`), else the delivery's note.
  const signature = isRecord(row.signature) && row.signature.validate !== true ? textFromHtml(row.signature.value, 160) : '';
  const signedBy = current?.stage === 'delivered' ? signature || deliveryNote : '';
  return {
    status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: current?.stage === 'in_transit' || current?.stage === 'exception' ? agreed : null,
    // The delivery the newest scan's own sentence plans, until a newer one.
    ...(planned?.expected_delivery ? planned : {}),
    ...(kilograms !== null ? { weight_kg: kilograms } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(current?.stage === 'delivered' && latest.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(point && (current?.stage === 'ready_for_pickup' || (current?.stage === 'delivered' && lastMovement(events) === 'ready_for_pickup')) ? { pickup_point: point } : {}),
    ...(labelled ? { canonical_tracking_number: number } : {}),
    ...(/^\d{11,12}$/.test(international) ? { international_tracking_number: international } : {}),
    events: events.slice(0, MAX_EVENTS),
  };
}

/**
 * The tracker's reply to a lookup. Its 404 with the no-results notice is the
 * only missing shipment; any other error reply leaves the answer open.
 */
export function parseGLSItalyReply(status: number, payload: unknown, raw: string, locale: GLSItalyLocale = 'en'): CarrierResult {
  // The number is checked before the reply is read.
  normalizeGLSItalyNumber(raw);
  if (status === 404) {
    const notice = isRecord(payload) ? textFromHtml(payload.exceptionText, 400) : '';
    if (ABSENT.test(notice) && !(isRecord(payload) && 'tuStatus' in payload)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'GLS Italy answered with an error instead of the shipment');
  }
  if (isRecord(payload) && !('tuStatus' in payload) && 'exceptionText' in payload) {
    throw new IndeterminateError(PROVIDER, 'GLS Italy answered with an error instead of the shipment');
  }
  return parseGLSItaly(payload, raw, locale);
}
