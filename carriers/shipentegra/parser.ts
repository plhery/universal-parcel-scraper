import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber, uspsPackageIdentifier } from '../../core/detection/index.js';
import { USPS_ROUTING_BARCODE } from '../../core/detection/usps.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, countryTimeZone, firstOccurrence } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { shipentegraGoesBack, shipentegraStage, shipentegraSummaryStage } from './status.js';

export const PROVIDER = 'ShipEntegra';
// A long history is a few kilobytes.
export const SHIPENTEGRA_MAX_BYTES = 256 * 1024;
// A ShipEntegra number: the nine-digit label number, with or without 1SE.
const NUMBER = /^(?:1SE)?(\d{9})$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/**
 * The nine digits the tracker looks a number up by. Its lookup refuses the 1SE
 * prefix, and every other shape is a number ShipEntegra does not issue.
 */
export function normalizeShipentegraNumber(raw: string): string {
  const digits = raw.length <= 64 ? NUMBER.exec(normalizeTrackingNumber(raw).toUpperCase())?.[1] : undefined;
  if (!digits) throw new InvalidInputError(PROVIDER, 'ShipEntegra numbers are 1SE and nine digits');
  return digits;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `ShipEntegra returned an invalid ${key}`);
  return clean(value, maxLength);
}

// A run of nine or more digits, with spaces, brackets, dots or hyphens between
// them, as phone numbers are written; a date stays.
const PHONE = /(?<![A-Z\d])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\d(?:[\s().-]{0,2}\d){8,}(?![A-Z\d])/gi;
// A clause naming who took or signed for the parcel, in a partner's words after the sentence.
const RECEIVER = /\s*\b(?:signed|signature|received by|picked up by|collected by|left with|delivered to|teslim alan|imza)[\s\S]*$/i;
// The name after the words saying who signed for or received the parcel, up to a comma, semicolon or bracket.
const SIGNER = /\b(?:signed(?:\s+for)?\s+by|received by|teslim alan)\s*[:\-–]?\s*([^,;()]+)/i;

/** A scan's wording, as the page shows it. */
export function shipentegraWording(event: string): string {
  return tidy(event);
}

function tidy(wording: string): string {
  return clean(wording).replace(/\s+([,;:.])/g, '$1').replace(/[\s,;:\-–(]+$/, '');
}

/** Who signed for or received the parcel, as a delivery scan's wording names them. */
export function shipentegraSigner(wording: string): string | undefined {
  const name = clean(SIGNER.exec(wording)?.[1] ?? '', 100).replace(/[\s.:\-–]+$/, '');
  return /\p{L}/u.test(name) ? name : undefined;
}

/**
 * A scan's clock, `2026-01-02 15:04`: a wall clock with no zone. ShipEntegra's
 * own scans and its partners' abroad share the field, so it stays local.
 */
function scanClock(value: string): string {
  const match = CLOCK.exec(value);
  const local = match ? `${match[1]}T${match[2]}:00` : '';
  // Parsing in UTC checks the calendar digits only; the wall clock keeps no offset.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  // Luxon rolls 24:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'ShipEntegra returned an invalid scan time');
  }
  return local;
}

// The label's sentence, which the tracker can date anew from one answer to the next, and the receipt that ends the wait it tells.
const AWAITING = /^shipentegra currently awaiting shipment\b/i;
const RECEIVED = /^package received at shipentegra distribution center\b/i;

/**
 * The scans with the label told by its day alone, since its hour changes from one answer to the next within a morning
 * and each hour would stand as one more announcement, and without a label dated after the receipt, which would tell a
 * parcel ShipEntegra holds as still awaited.
 */
function withLabelDay(events: CarrierEvent[]): CarrierEvent[] {
  const received = events.filter((event) => RECEIVED.test(event.description!)).map((event) => event.local_time!).sort()[0];
  return events.filter((event) => !AWAITING.test(event.description!) || !received || event.local_time! <= received)
    .map((event) => (AWAITING.test(event.description!) ? { ...event, local_time: event.local_time!.slice(0, 10) } : event));
}

// The line partner's arrival in the destination country: its rows from there on, and the local post's
// after them, come on the destination's wall clock.
const ARRIVED = /^received into final destination country\b/i;

/**
 * From the partner's arrival in the destination country on, its rows and the local post's are dated in
 * the destination's zone when it keeps one clock: a German post's scans into its round came at the minute
 * the post itself shows on Central European time, which Istanbul's clock put two hours early. Rows before
 * the arrival, and every row when the destination keeps several clocks, stay local.
 */
function destinationClocks(events: CarrierEvent[], destination: string): CarrierEvent[] {
  const zone = countryTimeZone(destination);
  const arrived = events.filter((event) => ARRIVED.test(event.description!)).map((event) => event.local_time!).sort()[0];
  if (!zone || !arrived) return events;
  return events.map((event) => {
    if (event.local_time! < arrived) return event;
    const time = firstOccurrence(DateTime.fromISO(event.local_time!, { zone })).toISO({ suppressMilliseconds: true });
    return time ? { ...event, time, time_zone: zone, time_zone_basis: 'destination' } : event;
  });
}

function projectRow(row: Record<string, unknown>): { key: string; event: CarrierEvent } {
  const description = shipentegraWording(text(row, 'event'));
  if (!description) throw new SchemaError(PROVIDER, 'ShipEntegra returned a scan without wording');
  const local = scanClock(text(row, 'date', 32));
  // The sentence and the partner's words stage the scan; a phone number or a clause naming who took the parcel does not.
  const staged = shipentegraStage(tidy(description.replace(PHONE, '').replace(RECEIVER, '')) || description);
  const event: CarrierEvent = {
    local_time: local,
    description,
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    ...(shipentegraGoesBack(description) ? { return_state: 'under_way' as const } : {}),
  };
  return { key: JSON.stringify([local, description]), event };
}

/**
 * The partners the page links a last-mile number to, by the tracker's own
 * name for them, whose links open that carrier's tracker. Widect's tracker
 * takes the delivering carrier's number, which the reply does not name, and
 * the catalog does not know DirectLink or Yodel; `SE` is ShipEntegra itself.
 */
const PARTNERS: ReadonlyMap<string, string> = new Map([
  ['dhl', 'dhl-express'],
  ['dhlecommerce', 'dhl-ecommerce'],
  ['fedex', 'fedex'],
  ['tnt', 'tnt'],
  ['ups', 'ups'],
  ['usps', 'usps'],
]);

/**
 * The carrier that takes the parcel on and its own number for it: a partner
 * the catalog knows, and a number that carrier's rules offer, without the
 * recipient's ZIP code a USPS routing barcode opens with.
 */
function handoff(payload: Record<string, unknown>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const carrier = PARTNERS.get(text(payload, 'last_mile_carrier', 40).toLowerCase());
  const compact = normalizeTrackingNumber(cleanScalar(payload.last_mile_tracking_number, 64));
  const delivery = USPS_ROUTING_BARCODE.test(compact) ? uspsPackageIdentifier(compact) ?? '' : compact;
  if (!carrier || !/^[A-Z0-9]{4,40}$/.test(delivery) || delivery.endsWith(number)) return {};
  return (detectCarrierMatch(delivery).candidates as string[]).includes(carrier)
    ? { delivery_carrier: carrier, delivery_tracking_number: delivery } : {};
}

/**
 * The reply of the tracker's `track_service.php` for one number. The status
 * the page shows is `status_description`, else `realCarrierStatusDescription`;
 * `NOTFOUND` is a number it does not know, which it echoes as an integer
 * ("0" for nine zeros). A shipment must name the number asked. The seller's
 * account id, the summary's delivery date and the domestic carrier are not read.
 * Who signed for a delivered parcel comes from its delivery scan's wording.
 */
export function parseShipentegra(payload: unknown, raw: string): CarrierResult {
  const number = normalizeShipentegraNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'ShipEntegra returned an invalid reply');
  // The lookup's refusal of a number shape it does not take: {"status":false,"message":"…"}.
  if (payload.status === false) throw new SchemaError(PROVIDER, 'ShipEntegra refused the number');
  const status = (text(payload, 'status_description', 40) || text(payload, 'realCarrierStatusDescription', 40)).toUpperCase();
  const echoed = cleanScalar(payload.tracking_number, 64).toUpperCase().replace(/^1SE/, '');
  const rows = payload.activities ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'ShipEntegra returned a shipment with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'ShipEntegra returned an oversized history');
  if (status === 'NOTFOUND') {
    if (!/^\d{1,9}$/.test(echoed) || Number(echoed) !== Number(number)) throw new SchemaError(PROVIDER, 'ShipEntegra answered for another number');
    if (rows.length) throw new IndeterminateError(PROVIDER, 'ShipEntegra reported scans for a number it does not know');
    throw new NotFoundError(PROVIDER);
  }
  if (!echoed) throw new SchemaError(PROVIDER, 'ShipEntegra returned a shipment without its number');
  if (echoed !== number) throw new IndeterminateError(PROVIDER, 'ShipEntegra answered for another shipment');

  const seen = new Set<string>();
  const scans: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'ShipEntegra returned an invalid scan');
    const scan = projectRow(row);
    if (seen.has(scan.key)) continue;
    seen.add(scan.key);
    scans.push(scan.event);
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  const events = withLabelDay(scans);
  // Newest first, as the page lists them; an oldest-first reply is turned round.
  const destination = text(payload, 'destination_country', 8).toUpperCase();
  const listed = (events[0]!.local_time as string) < (events.at(-1)!.local_time as string) ? events.reverse() : events;
  const newestFirst = destinationClocks(listed, destination);

  const newest = newestFirst[0]!;
  const scanned = newestFirst.find((event) => event.stage);
  // The tracker's word decides a delivery, a return or an exception, and stands in for scans without a stage.
  const summary = shipentegraSummaryStage(status);
  const decisive = summary === 'delivered' || summary === 'returned' || summary === 'exception' || !scanned ? summary : undefined;
  const stage = (decisive ?? scanned?.stage) as Stage | undefined;
  const source = decisive && decisive !== scanned?.stage ? 'carrier_map' : scanned?.stage_source;
  const deliveries = stage === 'delivered' ? newestFirst.filter((event) => event.stage === 'delivered') : [];
  const signer = deliveries.map((event) => shipentegraSigner(event.description!)).find(Boolean);
  const deliveredAt = deliveries[0]?.time;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(countryCode(destination) === destination ? { destination_country: destination } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...handoff(payload, number),
    events: newestFirst.slice(0, MAX_EVENTS),
    ...(newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
