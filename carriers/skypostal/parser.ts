import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withoutInternalRows } from '../../core/result/internalRows.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isSkypostalBilling, skypostalStage } from './status.js';

export const PROVIDER = 'SkyPostal';
// A thirty-scan history is about thirty kilobytes sealed.
export const SKYPOSTAL_MAX_BYTES = 1024 * 1024;
// Letters and digits, eight or more, at least one digit: SkyPostal's own
// numbers, its waybills and the references of the partners it hands over to.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The tracker's answer for a number it does not know: "No information available".
const UNKNOWN_NUMBER = '10001';
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
// A delivery's comment naming who took the parcel: "Entregue a …", "Recibido por: …", "Signed by …".
const TAKEN_BY = /^(?:(?:entregue|entregad[oa]|delivered)\s+(?:a|ao|à|para|to)|(?:recebid[oa]|recibid[oa]|received|signed(?:\s+for)?)\s+(?:por|by))\s*:?\s*(.+)$/i;
// The courier's app signing a scan with its version.
const APP_STAMP = /\bv\d+\.\d+(?:\.\d+)?$/i;
// Stages whose comment tells the recipient something: who took the parcel, why it was not delivered, where it waits.
// The other scans' comments are the hub's bag and manifest numbers, or the wording again.
const COMMENTED = new Set<Stage>(['delivered', 'failed_attempt', 'ready_for_pickup', 'exception']);
// Stages a delivery recorded earlier is not undone by.
const BEFORE_DELIVERY = new Set<Stage>(['pending', 'registered', 'accepted', 'in_transit', 'customs', 'out_for_delivery',
  'failed_attempt', 'ready_for_pickup']);

// SkyPostal's own steps after the parcel leaves Miami, at the station its code names but on Miami's clock: a flight of
// eight hours to São Paulo lands eight hours later by it, and the customs entry follows minutes after. The steps the
// people there tell, the airline's hand-over, the release and the partner's receipt, are on the station's clock: on
// Miami's some would have been written down before they happened, and the partner would leave before it received.
const LINE_CODES = new Set(['FDP', 'ATT', 'ATC', 'PCN', 'CEN']);
const HOME_ZONE = 'America/New_York';
// The declaration to the destination's customs and their entry of the parcel.
const PAPERWORK = new Set(['PCN', 'CEN']);
// The steps that stand in the country the parcel goes to: not the flight, nor a stop between flights.
const ARRIVAL_CODES = new Set(['ATC', 'DTP', 'PCN', 'CEN', 'CAC', 'CCH', 'DTL', 'TTC']);

/** A number for SkyPostal's tracker, in capitals; anything else is not one it issues. */
export function normalizeSkypostalNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'SkyPostal numbers are eight or more letters and digits');
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `SkyPostal returned an invalid ${key}`);
  return clean(value, maxLength);
}

/**
 * A scan's clock, `entry_date_str`, to the second, with no zone. SkyPostal's
 * own are the Miami server's wall clock, but a destination partner's are its
 * own, and one partner's came twice, from two feeds four hours apart.
 */
function scanClock(row: Record<string, unknown>): string {
  const match = CLOCK.exec(text(row, 'entry_date_str', 32));
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Parsing in UTC checks the calendar digits only; the wall clock keeps no offset.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  // Luxon rolls 24:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'SkyPostal returned an invalid scan time');
  }
  return local;
}

/** SkyPostal's waybill, the number its tracker keeps a shipment's scans under. */
function waybillOf(row: Record<string, unknown>): number {
  const value = row.trck_nmr_fol;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new SchemaError(PROVIDER, 'SkyPostal returned a scan without its waybill');
  return value;
}

interface Scan { key: string; label: string; event: CarrierEvent; signer: string; destination?: string }

/** Who took the parcel, as a delivery's comment names them. */
function signerOf(comment: string): string {
  const name = clean(TAKEN_BY.exec(comment)?.[1] ?? '', 100).replace(/[\s.,;:]+$/, '');
  return /\p{L}/u.test(name) ? name : '';
}

const codeOf = (row: Record<string, unknown>): string => text(row, 'track_cdg', 16).toUpperCase();

/**
 * A scan as the page lists it: its code, its wording, the partner's town or
 * else SkyPostal's station, and its clock. The comment of a delivery, of a
 * problem or of a parcel waiting follows the wording in brackets; the proof of
 * delivery and the partner's own number are not kept. In an `operated`
 * history the airport's operator tells the customs entry, on its own clock.
 */
function scanOf(row: Record<string, unknown>, operated: boolean): Scan {
  const code = codeOf(row);
  const description = text(row, 'track_description', 160);
  if (!description) throw new SchemaError(PROVIDER, 'SkyPostal returned a scan without wording');
  const local = scanClock(row);
  // Places come in capitals; a partner that wrote its town in lower case, an airport code for one, is put in capitals too.
  const locality = text(row, 'event_locality', 120);
  const location = (/\p{Lu}/u.test(locality) ? locality : locality.toLocaleUpperCase('es')) || text(row, 'iata_code', 8).toUpperCase();
  const staged = skypostalStage(code, description);
  const comment = text(row, 'track_obs', 200);
  const told = staged && COMMENTED.has(staged.stage) && /\p{L}{2}/u.test(comment) && !APP_STAMP.test(comment) && comment.toLowerCase() !== description.toLowerCase();
  const time = !locality && LINE_CODES.has(code) && !(operated && code === 'CEN') ? isoTime(local, HOME_ZONE)?.iso : undefined;
  const event: CarrierEvent = {
    local_time: local,
    ...(time ? { time, time_zone: HOME_ZONE, time_zone_basis: 'carrier' as const } : {}),
    ...(location ? { location } : {}),
    description: told ? `${description} (${comment})` : description,
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  const destination = ARRIVAL_CODES.has(code) ? countryCode(text(row, 'country_iso_code', 8)) : null;
  return { ...(destination ? { destination } : {}), key: JSON.stringify([local, code, description, location]), label: text(row, 'order_label', 64).toUpperCase(), event,
    signer: staged?.stage === 'delivered' ? signerOf(comment) : '' };
}

/** What a lookup read: the shipment's history, its waybill, and whether the reply itself names the number asked. */
export interface SkypostalReading {
  result: CarrierResult;
  waybill: number;
  named: boolean;
}

/**
 * The opened reply of the page's `asyncSingleTracking` lookup. A number the
 * tracker does not know comes back as one row with error 10001. The scans
 * belong to one waybill. A scan's `order_label` is the label the parcel then
 * travelled under, which is the number asked on some shipments' scans, and
 * the shipment is named when one of them, or the waybill, is the number.
 */
export function readSkypostal(payload: unknown, raw: string): SkypostalReading {
  const number = normalizeSkypostalNumber(raw);
  if (!isRecord(payload) || !isRecord(payload.shipmentSearchSingle)) throw new SchemaError(PROVIDER, 'SkyPostal returned an invalid envelope');
  const single = payload.shipmentSearchSingle;
  if (single.error !== null && single.error !== undefined) throw new IndeterminateError(PROVIDER, 'SkyPostal did not complete the lookup');
  const rows = single.data;
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'SkyPostal returned a lookup without scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'SkyPostal returned an oversized history');

  const errors: string[] = [];
  const waybills = new Set<number>();
  const seen = new Set<string>();
  const scans: Scan[] = [];
  const operated = rows.some((row) => isRecord(row) && codeOf(row) === 'DTP');
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'SkyPostal returned an invalid scan');
    const error = row.error ?? {};
    if (!isRecord(error)) throw new SchemaError(PROVIDER, 'SkyPostal returned an invalid scan error');
    const code = text(error, 'error_code', 16);
    if (code) {
      errors.push(code);
      continue;
    }
    waybills.add(waybillOf(row));
    const scan = scanOf(row, operated);
    if (seen.has(scan.key)) continue;
    seen.add(scan.key);
    scans.push(scan);
  }
  if (!scans.length) {
    // With no parcel scans the page opens its cargo view, for an air consignment.
    const cargo = payload.shipmentSearchSingleCargo;
    if (Array.isArray(cargo) && cargo.length) throw new IndeterminateError(PROVIDER, 'SkyPostal knows the number as an air consignment, not a parcel');
    if (rows.length === 1 && errors[0] === UNKNOWN_NUMBER) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'SkyPostal did not complete the lookup');
  }
  if (errors.length) throw new IndeterminateError(PROVIDER, 'SkyPostal did not complete the lookup');
  if (waybills.size > 1) throw new IndeterminateError(PROVIDER, 'SkyPostal answered with several shipments');
  const waybill = [...waybills][0]!;

  // Newest first, as the page lists them, without its charges.
  const events = withoutInternalRows(scans.map((scan) => scan.event), isSkypostalBilling)
    .sort((a, b) => (b.local_time as string).localeCompare(a.local_time as string));
  const newest = events[0]!;
  // A customs step written down after the partner received the parcel is late paperwork.
  const received = events.find((event) => event.provider_code === 'TTC');
  const paperwork = (event: CarrierEvent) => PAPERWORK.has(event.provider_code!) && received !== undefined
    && (event.local_time as string) > (received.local_time as string);
  const staged = events.find((event) => event.stage && !paperwork(event));
  // A destination partner's scans can come twice, from feeds whose clocks
  // differ by hours, so an earlier stage after a delivery does not undo it.
  const delivered = events.find((event) => event.stage === 'delivered');
  const current = delivered && BEFORE_DELIVERY.has(staged?.stage as Stage) ? delivered : staged;
  const stage = current?.stage as Stage | undefined;
  const destinations = new Set(scans.flatMap((scan) => scan.destination ?? []));
  const signer = stage === 'delivered' ? scans.find((scan) => scan.event === current)?.signer : '';
  return {
    waybill,
    named: String(waybill) === number || scans.some((scan) => scan.label === number),
    result: {
      status: stage ? languageStageStatus(stage) : 'unknown',
      ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source ?? 'carrier_map' } : {}),
      last_status_text: newest.description!,
      last_update: newest.time ?? null,
      ...(newest.time ? {} : { last_update_local: newest.local_time }),
      expected_delivery: null,
      ...(destinations.size === 1 ? { destination_country: [...destinations][0]! } : {}),
      ...(signer ? { signed_by: signer } : {}),
      events: events.slice(0, MAX_EVENTS),
      ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
    },
  };
}

/**
 * Whether the opened reply of the page's `shipmentSearchMultipleSkp` summary
 * names the number asked as the waybill's external number or current label.
 * Its `tracking_searched` only echoes the request.
 */
export function skypostalSummaryNames(payload: unknown, raw: string, waybill: number): boolean {
  const number = normalizeSkypostalNumber(raw);
  if (!Array.isArray(payload) || payload.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'SkyPostal returned an invalid summary');
  return payload.some((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'SkyPostal returned an invalid summary row');
    return row.trck_nmr_fol === waybill && [text(row, 'external_tracking', 64), text(row, 'order_label', 64)]
      .some((label) => label.toUpperCase() === number);
  });
}
