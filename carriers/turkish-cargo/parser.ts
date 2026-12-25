import { DateTime } from 'luxon';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, PlannedEvent } from '../../core/result/index.js';
import { plannedEvents } from '../../core/result/planned.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence, timeZoneCountry } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { airportTimeZone } from '../../places/index.js';
import { BOOKED, turkishCargoStage, turkishCargoWording } from './status.js';

export const provider = 'turkish-cargo';
export const PREFIX = '235';
export const ORIGIN = 'https://www.turkishcargo.com';
export const PAGE = `${ORIGIN}/en/cargo-tracking`;
/** The service the tracking page's client posts a waybill to. */
export const API = `${ORIGIN}/api/proxy/onlineServices/shipmentTracking`;
export const MAX_BYTES = 600_000;

const AIRPORT = /^[A-Z]{3}$/;
const CODE = /^[A-Z]{3}$/;
const FLIGHT = /^[A-Z0-9]{2}\d{1,5}[A-Z]?$/;
const CLOCK = /^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/;
const MAX_ROWS = 500;
/** Turkish Cargo's home clock, which its booking records keep. */
const HOME = 'Europe/Istanbul';
const MAX_LEGS = 50;
// PerimeterX answers a refused request with its block JSON, or a page titled so.
const BLOCK = /"appId"\s*:\s*"PX|px-captcha|captcha\.px-cloud\.net|<title>\s*Access to this page has been denied/i;

/** Turkish Cargo's prefix 235, then an eight-digit serial ending in the first seven digits' remainder by seven. */
export function normalizeTurkishCargoNumber(raw: string): string {
  // Waybills are written 235-12345675, 235 1234 5675 or without the prefix.
  const [, serial = ''] = /^(?:235)?(\d{8})$/.exec(typeof raw === 'string' ? raw.replace(/[\s-]/g, '') : '') ?? [];
  if (!serial || !hasMod7CheckDigit(serial)) {
    throw new InvalidInputError(provider, 'Enter a Turkish Cargo air waybill beginning with 235');
  }
  return PREFIX + serial;
}

/** The request body the tracking page's client sends for one waybill. */
export const trackingRequest = (number: string): string =>
  JSON.stringify({ trackingFilters: [{ shipmentPrefix: PREFIX, masterDocumentNumber: number.slice(3) }] });

/** The tracking page that searches one waybill on its own: it reads the prefix and serial from its address. */
export const turkishCargoPageUrl = (number: string): string =>
  `${PAGE}?${new URLSearchParams({ awbPrefix: PREFIX, awbNumber: number.slice(3) })}`;

/** Whether a reply is PerimeterX refusing the request rather than the service answering it. */
export const isBlocked = (body: string): boolean => BLOCK.test(body.slice(0, 20_000));

const invalid = (message: string): never => { throw new SchemaError(provider, message); };

/** Reads the service's reply text: a block is a challenge, never a missing waybill. */
export function decodeTurkishCargo(body: string): unknown {
  if (isBlocked(body)) throw new ChallengeError(provider, 'Turkish Cargo refused the tracking request');
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (/^\s*</.test(body)) throw new ChallengeError(provider, 'Turkish Cargo returned a page in place of tracking data');
    throw new SchemaError(provider, 'Turkish Cargo returned unreadable tracking JSON', { cause });
  }
}

const airport = (value: unknown): string => {
  const code = clean(value, 10).toUpperCase();
  return AIRPORT.test(code) ? code : '';
};

/** 11-Dec-2025 19:03:00 or 08-Dec-2025 10:22:55.343, a station's wall clock, as yyyy-MM-ddTHH:mm:ss. */
function wallClock(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const parts = CLOCK.exec(clean(value, 40));
  if (!parts) return invalid('Turkish Cargo returned an unreadable time');
  const [, day, month, year, hour, minute, second = '00'] = parts;
  const wall = DateTime.fromFormat(`${day!.padStart(2, '0')}-${month} ${year} ${hour}:${minute}:${second}`, 'dd-MMM yyyy HH:mm:ss',
    { zone: 'UTC', locale: 'en' });
  return wall.isValid ? wall.toFormat("yyyy-MM-dd'T'HH:mm:ss") : invalid('Turkish Cargo returned an impossible time');
}

/** A station's wall clock, dated on its airport's zone where the catalog knows the airport. */
function stationClock(local: string, station: string): Pick<CarrierEvent, 'local_time' | 'time' | 'time_zone' | 'time_zone_basis'> {
  const zone = station ? airportTimeZone(station) : null;
  const instant = zone ? firstOccurrence(DateTime.fromISO(local, { zone })) : null;
  const time = instant?.isValid ? instant.toISO({ suppressMilliseconds: true }) : null;
  return time ? { local_time: local, time, time_zone: zone!, time_zone_basis: 'place' } : { local_time: local };
}

/**
 * A booking's wall clock, read on Turkish Cargo's own clock in Istanbul: its record is written by the
 * booking system, whatever station the leg starts at, as a booking a provider copied at the same second shows.
 */
function bookingClock(local: string): Pick<CarrierEvent, 'local_time' | 'time' | 'time_zone' | 'time_zone_basis'> {
  const instant = firstOccurrence(DateTime.fromISO(local, { zone: HOME }));
  const time = instant.isValid ? instant.toISO({ suppressMilliseconds: true }) : null;
  return time ? { local_time: local, time, time_zone: HOME, time_zone_basis: 'carrier' } : { local_time: local };
}

/** A planned step at a station: its instant with the station's offset, else its wall clock. */
function plannedClock(local: string, station: string): Pick<PlannedEvent, 'time' | 'local_time'> {
  const clock = stationClock(local, station);
  return clock.time ? { time: clock.time } : { local_time: local };
}

const flightOf = (value: unknown): string => {
  const flight = clean(value, 12).toUpperCase();
  return FLIGHT.test(flight) ? flight : '';
};

interface Row { code: string; local: string; station: string; flight: string; description: string }

function rowOf(value: unknown): Row {
  if (!isRecord(value)) return invalid('Turkish Cargo returned an invalid history row');
  const code = clean(value.status, 10).toUpperCase();
  if (!CODE.test(code)) return invalid('Turkish Cargo returned an invalid status code');
  const local = wallClock(value.actualDatetime);
  if (!local) return invalid('Turkish Cargo returned a history row without a time');
  return { code, local, station: airport(value.station), flight: flightOf(value.flightNo),
    description: clean(value.description, 200) || turkishCargoWording(code) || code };
}

function eventOf(row: Row, destination: string): CarrierEvent {
  // The booking's time is when its record was written, on the carrier's clock rather than the station's.
  const clock = row.code === BOOKED ? bookingClock(row.local) : stationClock(row.local, row.station);
  let stage = turkishCargoStage(row.code);
  // A notice or a delivery away from the destination is a step on the way.
  if (destination && row.station && row.station !== destination && (stage === 'ready_for_pickup' || stage === 'delivered')) stage = 'in_transit';
  return {
    ...clock,
    description: row.flight && row.code !== BOOKED ? `${row.description}, flight ${row.flight}` : row.description,
    provider_code: row.code,
    ...(row.station && { location: row.station }),
    ...(stage && { stage, stage_source: 'carrier_map' as const }),
  };
}

interface Leg { flight: string; origin: string; destination: string; etd: string | null; eta: string | null }

function legOf(value: unknown): Leg | null {
  if (!isRecord(value)) return invalid('Turkish Cargo returned an invalid booked flight');
  const flight = flightOf(`${clean(value.carrierCode, 3)}${clean(value.flightNumber, 6)}`);
  const origin = airport(value.originCode), destination = airport(value.destinationCode);
  if (!flight || !origin || !destination) return null;
  return { flight, origin, destination, etd: wallClock(value.etd), eta: wallClock(value.eta) };
}

/**
 * The booked flights the history does not show flown yet: a departure without its DEP row at the
 * leg's origin, an arrival without its ARR or RCF row at the leg's destination.
 */
function plannedLegs(legs: readonly Leg[], rows: readonly Row[]): PlannedEvent[] {
  const done = (codes: readonly string[], flight: string, station: string) =>
    rows.some(row => codes.includes(row.code) && row.flight === flight && row.station === station);
  return legs.flatMap(leg => [
    ...(leg.etd && !done(['DEP'], leg.flight, leg.origin)
      ? [{ ...plannedClock(leg.etd, leg.origin), description: `Departure, flight ${leg.flight}`, location: leg.origin, stage: 'in_transit' as const }] : []),
    ...(leg.eta && !done(['ARR', 'RCF'], leg.flight, leg.destination)
      ? [{ ...plannedClock(leg.eta, leg.destination), description: `Arrival, flight ${leg.flight}`, location: leg.destination, stage: 'in_transit' as const }] : []),
  ]);
}

const instantOf = (step: { time?: string; local_time?: string }): number =>
  step.time ? Date.parse(step.time) : Date.parse(`${step.local_time}Z`);

/**
 * Reads the reply to `POST /api/proxy/onlineServices/shipmentTracking` for one waybill. An
 * unknown waybill comes back with no shipment. The history lists the booked legs first, then the
 * goods' movements in the order they happened, each on its station's wall clock.
 */
export function parseTurkishCargo(data: unknown, number: string): CarrierResult {
  if (!isRecord(data) || data.status !== 'SUCCESS' || !isRecord(data.result)) return invalid('Turkish Cargo did not return its tracking result');
  const shipments = data.result.shipmentTrackings;
  if (!Array.isArray(shipments)) return invalid('Turkish Cargo omitted its shipment list');
  // The page words it "No results found."
  if (!shipments.length) throw new NotFoundError(provider);
  const serial = number.slice(3);
  const matching = shipments.filter(shipment => isRecord(shipment)
    && (typeof shipment.shipmentPrefix === 'string' || typeof shipment.shipmentPrefix === 'number') && String(shipment.shipmentPrefix).trim() === PREFIX
    && clean(shipment.masterDocumentNumber, 12) === serial);
  const shipment: unknown = matching[0];
  if (matching.length !== 1 || !isRecord(shipment)) throw new IndeterminateError(provider, 'Turkish Cargo answered for another air waybill');

  const history = shipment.trackingHistoryDetails ?? [];
  const booked = shipment.bookingFlightDetails ?? [];
  if (!Array.isArray(history) || history.length > MAX_ROWS) return invalid('Turkish Cargo returned an invalid history');
  if (!Array.isArray(booked) || booked.length > MAX_LEGS) return invalid('Turkish Cargo returned invalid booked flights');
  const destination = airport(shipment.destinationCode);
  const rows = history.map(rowOf);
  const moves = rows.filter(row => row.code !== BOOKED);
  // The tracker lists the movements oldest first; repeats are read once.
  const seen = new Set<string>();
  const events = moves.map(row => eventOf(row, destination)).reverse().filter(event => {
    const key = JSON.stringify([event.provider_code, event.description, event.local_time, event.location]);
    return !seen.has(key) && Boolean(seen.add(key));
  });
  if (!events.length) {
    // Each booked leg has its row, dated when the booking was last written, which a later
    // rebooking moves: once the goods move it says no more, before then it is the waybill's start.
    const bookings = new Map<string, Row>();
    for (const row of rows) if (row.code === BOOKED && !bookings.has(row.local)) bookings.set(row.local, row);
    events.push(...[...bookings.values()].map(row => eventOf(row, destination)).reverse());
  }

  const latest = Math.max(...events.map(instantOf).filter(Number.isFinite));
  const delivered = events.some(event => event.stage === 'delivered');
  const planned = delivered ? [] : plannedEvents(plannedLegs(booked.map(legOf).filter((leg): leg is Leg => leg !== null), moves)
    .filter(step => !(instantOf(step) < latest)));
  if (!events.length) {
    throw new NoHistoryError(provider, 'Turkish Cargo lists the air waybill without events', { reason: 'listed', plannedEvents: planned });
  }
  // A row recorded after the delivery does not take it back.
  const current = events.find(event => event.stage === 'delivered') ?? events.find(event => event.stage) ?? events[0]!;
  const stage = current.stage as Stage | undefined;
  const weight = shipment.weightUnit === 'KG' && typeof shipment.weight === 'number' && shipment.weight > 0 ? shipment.weight : null;
  const country = destination ? timeZoneCountry(airportTimeZone(destination) ?? '') : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: current.description ?? null,
    ...(current.provider_code && { provider_code: current.provider_code }),
    last_update: current.time ?? null,
    ...(current.local_time && { last_update_local: current.local_time }),
    ...(weight && { weight_kg: weight }),
    ...(country && { destination_country: country }),
    events,
    ...(planned.length && { planned_events: planned }),
  };
}
