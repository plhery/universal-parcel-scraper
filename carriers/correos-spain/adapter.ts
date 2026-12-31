
import { lookupBudget, readerLanguage, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { isCorreosSpainExpeditionCode } from '../../core/detection/correosSpain.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { lastParcelOut, MAX_SHIPMENT_PARCELS } from '../../core/result/parcels.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { zonedTime } from '../../core/time/index.js';
import { clean, cleanScalar, fetchBounded, parseJsonBytes, UpstreamHttpError, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { isCorreosExpressCode } from '../correos-express/status.js';
import { CORREOS_HOME_ZONE, correosDestinationZone, correosOriginZone, correosUnitCountry } from './clock.js';
import { classifyCorreosSpainStatus, correosSpainEnglishSummary, startsCorreosSpainReturn } from './status.js';

// Protocol provenance:
// - Prior art (structure + vocabulary, verified independently below, MIT):
//   https://github.com/ha-parcel-integrations/ha-correos (api.py, parcels.py,
//   tests/payloads.py — keyless localizador endpoint, codError envelope,
//   event shape, Europe/Madrid split timestamps, full status map).
// - Live verification 2026-09-10: unknown codes answer HTTP 200 with
//   [0].error.codError "3" (Sin Trazabilidad en Minerva) and eventos:null.
//   The transport status is always 200; only the envelope decides.
// - Success shape confirmed against a real ES parcel 2026-08-24 by the
//   prior-art client (admitted → classified → out-for-delivery → failed
//   attempt → office hold → collected); the map lives in status.ts.
const TRACKING_ENDPOINT = 'https://localizador.correos.es/canonico/eventos_envio_servicio';
// The localizador only knows parcel codes. The public tracker's own search
// names the parcels of an expedition code, and answers 204 for an unknown one.
// It also gives each scan's unit, which names the country of an item sent abroad.
const EXPEDITION_ENDPOINT = 'https://api1.correos.es/digital-services/searchengines/api/v1/envios';
// The office locator's search on correos.es, keyless like the tracker's. It
// places free text and lists the offices around that place.
const OFFICE_SEARCH_ENDPOINT = 'https://api1.correos.es/digital-services/searchloc/api/v1/offices';
/** The locator answers within a second. */
const OFFICE_TIMEOUT_MS = 3_000;
/** Offices a tracker remembers: a waiting parcel is looked up again and again. */
const MAX_REMEMBERED_OFFICES = 500;
/** How long an office's hours stand before the locator is asked again. */
const OFFICE_KEPT_MS = 24 * 3_600_000;
/** Metres around the place an office's name points to: ten kilometres reach a city's branches from its centre. */
const OFFICE_SEARCH_RADIUS_M = 10_000;
/** The search answers within a second too, and an item's destination does not change. */
const DESTINATION_TIMEOUT_MS = 3_000;
const MAX_REMEMBERED_DESTINATIONS = 500;
const DEFAULT_TIMEOUT_MS = 15_000;
/** `fetchBounded` repeats a request that failed in transit once, after this pause. */
const TRANSIENT_RETRY_DELAY_MS = 1_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_EVENTS_TO_RETURN = 100;
/** The whole text of a row that is no scan, its placeholder-like code. */
const PLACEHOLDER = 'A1234568';
const HOUR_MS = 60 * 60 * 1000;
// The kinds of unit Correos opens a name with, before the town: a delivery unit, a sorting centre, a customs office.
const UNIT_KIND = /^(?:UD|URP|USE|CTA|CAM \d+|CENTRO LOG[IÍ]STICO INTEGRADO DE|CABECERA DE ZONA ADUANERA DE)\s+/;
// What tells a town's units apart after its name, with a branch's street or quarter.
const UNIT_NUMBER = /\s+(?:OP|ADT|(?:SUC|USE|CIRCULAR|UNIDAD DE REPARTO)\b.*)$/;
// Names without a town, or, as a "UAM DE CLI", that can hold a client's instead.
const NO_UNIT_TOWN = /^(?:$|(?:UNIDAD|OFICINA|CENTRO|CORREOS|CEX|CAM|UAM|USE|SUC|CIRCULAR)\b)|\d/;

const STAMP_FORMAT = 'dd/MM/yyyy HH:mm:ss';

/**
 * When a scan happened. Correos splits it into fecEvento (DD/MM/YYYY) and
 * horEvento (HH:MM:SS, midnight when absent), a wall clock, read in Spanish
 * time: Europe/Madrid, the Canary Islands' units included. An origin post's
 * scans on an item from abroad, and the destination post's on an item sent
 * abroad, have that post's wall clock (clock.ts): they are read in `zone`,
 * its own, or kept as a wall clock when `zone` is null, as the post's country
 * keeps several. `timestamp` orders the scans, on Madrid's reading for a wall
 * clock.
 */
function parsedTime(dateValue: unknown, timeValue: unknown, zone: string | null | undefined): { time?: string; local_time?: string; timestamp: number } | null {
  const date = clean(dateValue, 16);
  if (!date) return null;
  const clock = clean(timeValue, 16) || '00:00:00';
  const stamp = `${date} ${clock}`;
  const home = zonedTime(stamp, STAMP_FORMAT, CORREOS_HOME_ZONE, { locale: 'es-ES' });
  if (!home || zone === undefined) return home && { time: home.iso, timestamp: home.timestamp };
  const placed = zone ? zonedTime(stamp, STAMP_FORMAT, zone, { locale: 'es-ES' }) : null;
  if (placed) return { time: placed.iso, timestamp: placed.timestamp };
  const [day, month, year] = date.split('/');
  return { local_time: `${year}-${month}-${day}T${clock}`, timestamp: home.timestamp };
}

export function normalizeCorreosSpainTrackingNumber(raw: string): string {
  // The localizador accepts any Correos-issued code (S10 ES, PQ domestic,
  // PR-prefixed); the codError envelope — not the shape — decides unknown.
  const value = raw.toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  if (!/^[A-Z0-9]{4,40}$/.test(value) || !/\d/.test(value)) {
    throw new InvalidInputError('Correos', 'Correos tracking requires a tracking code with letters, numbers and a digit');
  }
  return value;
}

export function correosSpainTrackingUrl(rawTrackingNumber: string): string {
  const url = new URL('https://www.correos.es/es/es/herramientas/localizador/envios/detalle');
  url.searchParams.set('tracking-number', normalizeCorreosSpainTrackingNumber(rawTrackingNumber));
  return url.toString();
}

const code = (value: unknown) => clean(value, 64).toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');

/** The codes of the parcels an expedition code stands for, from the public tracker's search. */
export function parseCorreosSpainExpeditionResponse(payload: unknown, expeditionCode: string): string[] {
  const requested = normalizeCorreosSpainTrackingNumber(expeditionCode);
  const shipments: unknown = isRecord(payload) ? payload.shipment : undefined;
  if (!Array.isArray(shipments) || !shipments.every(isRecord)) {
    throw new SchemaError('Correos', 'Correos returned an invalid expedition response');
  }
  const parcels = [...new Set(shipments.filter((shipment) => code(shipment.expeditionCode) === requested)
    .map((shipment) => code(shipment.shipmentCode)))];
  if (!parcels.length) throw new SchemaError('Correos', 'Correos returned a different expedition');
  if (!parcels.every((parcel) => /^[A-Z0-9]{4,40}$/.test(parcel))) {
    throw new SchemaError('Correos', 'Correos did not return the expedition parcel');
  }
  if (parcels.length > MAX_SHIPMENT_PARCELS) throw new IndeterminateError('Correos', 'Correos expedition holds too many parcels to read');
  return parcels;
}

interface Office {
  /** Its street and town, a line each. */
  address: string;
  hours: PickupHours | null;
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

/** A day of an office as the locator words it: `DE 08:30 A 14:30 Y DE 16:30 A 20:00`, or `SIN SERVICIO`, which is `[]`. */
function officeDay(value: unknown): DayHours | null {
  // The week in one line ends with a `SIN SERVICIO` for each part of the day the office does not open.
  const text = clean(value, 120).replace(/(?: SIN SERVICIO)+$/, '');
  if (text === 'SIN SERVICIO') return [];
  const spans = text.split(' Y ').map((span) => /^DE (\d{1,2}:\d{2}) A (\d{1,2}:\d{2})$/.exec(span));
  return spans.every((span) => span !== null) ? dayHours(spans.map((span) => [span[1], span[2]] as const)) : null;
}

/**
 * When an office is open. The locator gives every office `SIN SERVICIO` on Saturday, those of shopping centres
 * included, so only a Saturday with hours is told; its `desHoliday` does not name Sunday, which is left out.
 */
function officeHours(office: Record<string, unknown>): PickupHours | null {
  const times = isRecord(office.timetables) ? office.timetables : {};
  const zone = pointTimeZone('ES', clean(office.postalCode, 10));
  const week = WEEKDAYS.map((day) => officeDay(times[`des${day}`] ?? times.desMondayToFriday));
  if (!zone || !week.some((day) => day?.length)) return null;
  const saturday = officeDay(times.desSaturday);
  return pickupHours({ time_zone: zone, read_at: new Date().toISOString(), week: [...week, saturday?.length ? saturday : null, null] });
}

/**
 * The office the locator's reply lists under `codired`, with its street, town and hours. Its phone, email and
 * coordinates are not read.
 */
function officeOf(payload: unknown, codired: string): Office | null {
  const others = isRecord(payload) ? payload.others : undefined;
  const offices: unknown = isRecord(others) ? others.offices : undefined;
  if (!Array.isArray(offices)) return null;
  // The locator's officeId is the unit code: correos.es books an office's appointments with it as codired.
  const office: unknown = offices.find((candidate) => isRecord(candidate) && cleanScalar(candidate.officeId, 16) === codired);
  if (!isRecord(office)) return null;
  const street = clean(office.address, 120);
  const town = clean(office.cityName, 80);
  if (!street || !town) return null;
  return { address: `${street}\n${[clean(office.postalCode, 10), town].filter(Boolean).join(' ')}`, hours: officeHours(office) };
}

/** The name in `firma_receptor`, or nothing for a link, an image or a bare mark. */
function signerName(value: unknown): string {
  const name = clean(value, 120);
  return /\p{L}{2}/u.test(name) && /^[\p{L}\p{M}*][\p{L}\p{M}*.,'’ºª -]*$/u.test(name) ? name : '';
}

const eventCode = (rawEvent: JsonObject) => clean(rawEvent.codEvento, 32).toLocaleUpperCase('en-US');

/**
 * The scans of an item Spain sent abroad that its destination post made: from customs to the delivery, after the item
 * left Spain's exchange office and before a return starts.
 */
function destinationScans(rows: readonly JsonObject[], requested: string): Set<JsonObject> {
  const found = new Set<JsonObject>();
  if (!requested.endsWith('ES') || !isValidS10TrackingNumber(requested)) return found;
  const dated = rows.map((row) => ({ row, timestamp: parsedTime(row.fecEvento, row.horEvento, undefined)?.timestamp ?? Number.NaN }))
    .filter(({ timestamp }) => Number.isFinite(timestamp)).sort((left, right) => left.timestamp - right.timestamp);
  let left = false;
  for (const { row } of dated) {
    const scan = eventCode(row);
    if (startsCorreosSpainReturn(scan) || classifyCorreosSpainStatus(scan)?.stage === 'returned') break;
    if (scan === 'C010000V') left = true;
    else if (left && /^[EFGHIP]/.test(scan)) found.add(row);
  }
  return found;
}

/** The one title of a failed attempt that tells why: "Intento de entrega. Ausente". */
const REASON_IN_TITLE = 'H01R420V';

/**
 * A scan's words: its title, or, for a failed attempt whose title gives no reason ("Realizado intento de entrega"), the
 * sentence beside it, which does.
 */
function wordsOf(row: JsonObject, code: string): string {
  const failed = classifyCorreosSpainStatus(code)?.stage === 'failed_attempt' && code !== REASON_IN_TITLE;
  return (failed && clean(row.desTextoAmpliado, 500)) || clean(row.desTextoResumen, 500);
}

/** The reply's shipment, in a single-element array, or bare as some error bodies come. */
const envelopeOf = (payload: unknown): unknown => (Array.isArray(payload) ? payload[0] : payload);

// The waits at a Correos office, and the return handed over at one. A Citypaq locker (H260800V) or a pickup point (GPUDO01V)
// can be in another town than the unit that left the parcel there.
const AT_OFFICE: ReadonlySet<string> = new Set(['H01I350V', 'H01I330V', 'G01L020V', 'H070000V', 'I01H230V']);

/**
 * The town a unit of Correos in Spain is named after, or '': "UD EXAMPLE" is a delivery unit, "EXAMPLE SUC 21. IBIZA" the
 * city's branch in Ibiza street. The first two of its code's seven digits are a province. Correos numbers units abroad
 * another way, and another post's office number can be a Spanish unit's in its table.
 */
function unitTown(unit: unknown, name: unknown): string {
  if (!/^(?:0[1-9]|[1-4]\d|5[0-2])\d{5}$/.test(cleanScalar(unit, 16))) return '';
  const town = clean(name, 300).toUpperCase().replace(UNIT_KIND, '').replace(UNIT_NUMBER, '').trim();
  return NO_UNIT_TOWN.test(town) ? '' : town;
}

const scanRows = (envelope: JsonObject): JsonObject[] => (Array.isArray(envelope.eventos) ? envelope.eventos : []).filter(isRecord).slice(0, 500);

/** The country the search's reply gives a unit of, for a scan among `scans`, or null. */
function searchedDestination(payload: unknown, parcel: string, scans: ReadonlySet<JsonObject>): string | null {
  const shipments: unknown = isRecord(payload) ? payload.shipment : undefined;
  const shipment = (Array.isArray(shipments) ? shipments : []).filter(isRecord).find((candidate) => code(candidate.shipmentCode) === parcel);
  // The search gives no event code: a scan is known by its date and time.
  const moment = (day: unknown, hour: unknown) => `${clean(day, 16)} ${clean(hour, 16)}`;
  const abroad = new Set([...scans].map((row) => moment(row.fecEvento, row.horEvento)));
  const rows = (Array.isArray(shipment?.events) ? shipment.events : []).filter(isRecord);
  for (const row of rows) {
    const country = abroad.has(moment(row.eventDate, row.eventTime)) ? correosUnitCountry(row.codired) : null;
    if (country) return country;
  }
  return null;
}

/** `expeditionCode` binds a parcel found through its expedition to that expedition. */
export function parseCorreosSpainTrackingResponse(payload: unknown, trackingNumber: string, expeditionCode?: string): CarrierResult {
  return parseTracking(payload, trackingNumber, expeditionCode).result;
}

/**
 * `office` is the unit code of the office the result names as its pickup point, else empty. `destination` is the
 * country of an item sent abroad, when known.
 */
function parseTracking(payload: unknown, trackingNumber: string, expeditionCode?: string, destination: string | null = null):
{ result: CarrierResult; office: string } {
  const requested = normalizeCorreosSpainTrackingNumber(trackingNumber);
  const envelope = envelopeOf(payload);
  if (!isRecord(envelope)) throw new SchemaError('Correos', 'Correos returned an invalid tracking response');
  const returned = code(envelope.codEnvio);
  if (!returned) throw new SchemaError('Correos', 'Correos did not return a shipment identifier');
  if (returned !== requested) {
    // The localizador also finds a shipment by a reference its sender gave it, and answers with
    // that shipment's own code. A short reference, four digits say, is any number of strangers'.
    if ([envelope.numReferencia1, envelope.numReferencia2, envelope.numReferencia3].some((reference) => code(reference) === requested)) {
      throw new InvalidInputError('Correos', 'Correos knows the code only as a sender\'s reference for another shipment code',
        { reason: 'sender_reference' });
    }
    throw new SchemaError('Correos', 'Correos returned a different shipment');
  }
  if (expeditionCode !== undefined && code(envelope.codExpedicion) !== normalizeCorreosSpainTrackingNumber(expeditionCode)) {
    throw new SchemaError('Correos', 'Correos returned a parcel of a different expedition');
  }
  const error = envelope.error;
  if (!isRecord(error) || (typeof error.codError !== 'string'
    && (typeof error.codError !== 'number' || !Number.isFinite(error.codError)))) {
    throw new SchemaError('Correos', 'Correos returned a response without a result envelope');
  }
  // Any non-zero codError (e.g. "3" Sin Trazabilidad) means unknown or
  // not-yet-scanned: a domain outcome, never a transport failure.
  if (String(error.codError) !== '0') throw new NotFoundError('Correos');
  const rawEvents = envelope.eventos;
  if (rawEvents !== undefined && !Array.isArray(rawEvents)) {
    throw new SchemaError('Correos', 'Correos returned invalid tracking history');
  }
  const read: Array<{ event: CarrierEvent; classified: ClassifiedStatus | undefined; timestamp: number; row: JsonObject }> = [];
  const seen = new Set<string>();
  const rows = scanRows(envelope);
  const codes = rows.map(eventCode).filter(Boolean);
  const abroad = destinationScans(rows, requested);
  // codired is the unit holding the parcel, whose address the office locator gives.
  const officeCode = cleanScalar(envelope.codired, 16);
  rows.forEach((rawEvent) => {
    const code = eventCode(rawEvent);
    // Both texts are worded in the language codIdioma names. A code the
    // reply leaves without one, as the English does HI10002V, takes its English.
    const description = wordsOf(rawEvent, code) || correosSpainEnglishSummary(code) || code;
    const time = parsedTime(rawEvent.fecEvento, rawEvent.horEvento,
      abroad.has(rawEvent) ? correosDestinationZone(destination) : correosOriginZone(requested, { code }));
    if (!time || !description || description === PLACEHOLDER) return;
    const identity = `${time.time ?? time.local_time}\u0000${description}\u0000${code}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    const classified = classifyCorreosSpainStatus(code);
    read.push({
      // An unmapped code keeps no stage: the sync classifies the wording and
      // records where the stage came from instead of assuming movement here.
      event: {
        ...(time.time ? { time: time.time } : { local_time: time.local_time }),
        location: '',
        description,
        // The code keys the app's review of a scan the map does not stage.
        ...(/^[A-Z0-9.]{1,32}$/.test(code) ? { provider_code: code } : {}),
        ...(classified ? { stage: classified.stage } : {}),
      },
      classified,
      timestamp: time.timestamp,
      row: rawEvent,
    });
  });
  // The localizador serves the whole Correos group. Correos's own codes carry letters: an
  // all-digit number whose every coded scan is a Correos Express situation is Correos Express's.
  if (/^\d+$/.test(requested) && codes.length > 0 && codes.every(isCorreosExpressCode)) {
    throw new InvalidInputError('Correos', 'Correos Express tracks this shipment', { reason: 'other_carrier' });
  }
  // One admission can come twice, an hour apart to the second: the earlier is on the Canary Islands' clock.
  const admissions = new Set(read.filter(({ event }) => event.provider_code === 'A010000V').map(({ timestamp }) => timestamp));
  const parsed = read.filter(({ event, timestamp }) => event.provider_code !== 'A010000V' || !admissions.has(timestamp + HOUR_MS));
  // The localizador lists oldest first; the parcel state is the latest entry.
  if (listsNewestFirst(parsed.map(({ event }) => event)) === false) parsed.reverse();
  parsed.sort((left, right) => right.timestamp - left.timestamp);
  // An admission listed after a scan that moved the parcel, as an import's minutes after Correos sorted it, is Correos
  // taking it over on the way, not its acceptance: no step back.
  let moved = false;
  for (const entry of [...parsed].reverse()) {
    const stage = entry.event.stage;
    if (stage === 'accepted' && moved) {
      entry.event = { ...entry.event, stage: 'in_transit' };
      entry.classified = { status: 'in_transit', stage: 'in_transit' };
    }
    if (stage && !['registered', 'accepted', 'customs', 'exception'].includes(stage)) moved = true;
  }
  // Once a scan sends the parcel back, the scans after it are the way back, worded and coded like the way out.
  let returning = false;
  for (const entry of [...parsed].reverse()) {
    const code = entry.event.provider_code ?? '';
    returning ||= startsCorreosSpainReturn(code);
    if (!returning && entry.event.stage !== 'returned') continue;
    entry.classified = classifyCorreosSpainStatus(code, true);
    entry.event = { ...entry.event, ...(entry.classified ? { stage: entry.classified.stage } : {}), provider_leg: 'return' };
  }
  // The envelope's unit is the newest scan's. Another post's scans, at either end, are in none of Spain's, and a door, the
  // sender's too, can be in another town than the unit that goes there: only a parcel collected at its office was handed
  // over in it.
  const latest = parsed[0];
  const [newest = '', before = ''] = parsed.slice(0, 2).map(({ event }) => event.provider_code ?? '');
  const stage = classifyCorreosSpainStatus(newest)?.stage;
  const handedOver = stage === 'delivered' || stage === 'returned';
  const atDoor = !AT_OFFICE.has(newest) && (stage === 'failed_attempt' || stage === 'ready_for_pickup' || (handedOver && !AT_OFFICE.has(before)));
  const inSpain = latest && !abroad.has(latest.row) && latest.event.stage !== 'registered'
    && correosOriginZone(requested, { code: latest.event.provider_code ?? '' }) === undefined;
  const town = inSpain && !atDoor ? unitTown(envelope.codired, envelope.nom_codired) : '';
  if (latest && town) latest.event = { ...latest.event, location: `${town}, ES` };
  const events = parsed.slice(0, MAX_EVENTS_TO_RETURN).map(({ event }) => event);
  // Office name (nom_codired), weight (peso grams) and dimensions travel on
  // the envelope. The office is only a pickup signal when the parcel is
  // actually awaiting collection; weight/dims are operational parcel data.
  const office = clean(envelope.nom_codired, 300) || null;
  const grams = Number(envelope.peso);
  const weightKg = Number.isFinite(grams) && grams > 0 ? Math.round((grams / 1000) * 1000) / 1000 : null;
  const dims = [envelope.largo, envelope.ancho, envelope.alto].map((value) => Number(value));
  // Sides are centimetres, except on some international items that give metres:
  // no parcel is under a centimetre on every side.
  const sides = dims.every((value) => value < 1) ? dims.map((value) => Math.round(value * 1000) / 10) : dims;
  const dimensionsText = dims.every((value) => Number.isFinite(value) && value > 0)
    ? `${sides[0]} x ${sides[1]} x ${sides[2]} cm` : null;
  // nombre_cliente is the recipient's name, as the tracker shows it, and firma_receptor who
  // signed for the parcel; weight and dimensions are operational parcel data.
  const recipient = clean(envelope.nombre_cliente, 120);
  const address = clean(envelope.direccion_cliente, 300);
  const signer = signerName(envelope.firma_receptor);
  const extras = {
    ...(destination ? { destination_country: destination } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(signer && latest?.event.stage === 'delivered' ? { signed_by: signer } : {}),
    ...(weightKg != null ? { weight_kg: weightKg } : {}),
    ...(dimensionsText ? { dimensions_text: dimensionsText } : {}),
  };
  // Correos names the unit from its own table: another post's office number there is a Spanish unit's name.
  const foreignUnit = Boolean(latest) && abroad.has(latest!.row) && /^\d+$/.test(officeCode);
  const waiting = latest?.event.stage === 'ready_for_pickup' && !foreignUnit && office;
  const pickupExtras = waiting ? { pickup_point: office } : {};
  const pickupOffice = waiting && /^\d{1,16}$/.test(officeCode) ? officeCode : '';
  if (!latest) {
    return {
      result: {
        status: 'unknown',
        last_status_text: clean(envelope.resumen_ultimo, 500) || 'Tracking information received',
        last_update: null,
        expected_delivery: null,
        ...extras,
        events,
      },
      office: '',
    };
  }
  // An origin post's scan from a country of several clocks keeps only its wall clock.
  const lastLocal = !latest.event.time && latest.event.local_time ? { last_update_local: latest.event.local_time } : {};
  if (!latest.classified) {
    return {
      result: {
        status: 'unknown',
        last_status_text: latest.event.description,
        last_update: latest.event.time ?? null,
        ...lastLocal,
        expected_delivery: null,
        ...extras,
        ...pickupExtras,
        events,
      },
      office: pickupOffice,
    };
  }
  const deliveredAt = latest.classified.status === 'delivered' ? latest.event.time ?? null : null;
  return {
    result: {
      status: latest.classified.status,
      current_stage: latest.classified.stage,
      last_status_text: latest.event.description,
      last_update: latest.event.time ?? null,
      ...lastLocal,
      expected_delivery: null,
      ...extras,
      ...pickupExtras,
      ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
      events,
    },
    office: pickupOffice,
  };
}

/**
 * The languages the localizador words its scans in. It answers any other
 * `codIdioma`, Catalan, Galician or Basque included, in Spanish.
 */
export type CorreosSpainLanguage = 'EN' | 'ES' | 'PT' | 'FR';

export class CorreosSpainTracker {
  readonly timeoutMs: number;
  readonly fetcher: typeof fetch | undefined;
  private readonly userAgent: string;
  /** An office's address does not change; its hours are read again after a day. */
  private readonly offices = new Map<string, Office & { until: number }>();
  /** The country an item sent abroad was found bound for. */
  private readonly destinations = new Map<string, string>();

  constructor(options: { timeoutMs?: number; fetcher?: typeof fetch; userAgent?: string } = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetcher = options.fetcher;
    this.userAgent = userAgentOf(options.userAgent);
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('Correos tracking timeout must be positive');
    }
  }

  /** `language` is the `codIdioma` that words the scans. */
  async fetch(rawTrackingNumber: string, context: TrackingContext = {}, language: CorreosSpainLanguage = 'EN'): Promise<CarrierResult> {
    const trackingNumber = normalizeCorreosSpainTrackingNumber(rawTrackingNumber);
    const expedition = isCorreosSpainExpeditionCode(trackingNumber);
    // The default budget covers each request, its pause and its one transient retry, and the office's address or the destination.
    const budget = lookupBudget(context, (expedition ? 2 : 1) * (2 * this.timeoutMs + TRANSIENT_RETRY_DELAY_MS)
      + Math.max(OFFICE_TIMEOUT_MS, DESTINATION_TIMEOUT_MS));
    const request = async (url: string) => {
      const { response, bytes } = await fetchBounded(url, {
        signal: budget.signal,
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent': this.userAgent,
        },
      }, {
        provider: 'Correos tracking',
        timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
        maxBytes: MAX_RESPONSE_BYTES,
        retryTransient: true,
        deadline: budget.deadline,
        allowHttpError: true,
        fetcher: this.fetcher,
      });
      if (!response.ok) throw new UpstreamHttpError('Correos tracking', response.status);
      return { response, bytes };
    };
    const read = async (parcel: string): Promise<CarrierResult> => {
      // The localizador words its scans in the language codIdioma names, whatever Accept-Language says.
      const { bytes } = await request(`${TRACKING_ENDPOINT}/${encodeURIComponent(parcel)}`
        + `?codAplicacion=60&codCanal=3&codIdioma=${language}&indUltEvento=N`);
      // A code the search returns as its own parcel is tracked as any parcel code.
      const payload = parseJsonBytes(bytes, 'Correos tracking');
      const destination = await this.destination(payload, parcel, budget.signal, budget.remainingMs());
      const { result, office } = parseTracking(payload, parcel, parcel === trackingNumber ? undefined : trackingNumber, destination);
      // The localizador names the office holding the parcel without its address and hours, which the office locator adds.
      if (office && result.pickup_point) {
        const found = await this.office(office, result.pickup_point, budget.signal, budget.remainingMs());
        if (found) result.pickup_point = `${result.pickup_point}\n${found.address}`;
        if (found?.hours) result.pickup_hours = found.hours;
      }
      return result;
    };
    let parcels = [trackingNumber];
    if (expedition) {
      const found = await request(`${EXPEDITION_ENDPOINT}?${new URLSearchParams({ text: trackingNumber, language: 'ES' })}`);
      if (found.response.status === 204) throw new NotFoundError('Correos');
      parcels = parseCorreosSpainExpeditionResponse(parseJsonBytes(found.bytes, 'Correos tracking'), trackingNumber);
    }
    return parcels.length === 1 ? read(parcels[0]!) : lastParcelOut('Correos', parcels, read);
  }

  /**
   * The country an item Spain sent abroad goes to, once its destination post scanned it: the localizador names the unit
   * of the newest scan alone, and the public tracker's search each scan's.
   */
  private async destination(payload: unknown, parcel: string, signal: AbortSignal, remainingMs: number): Promise<string | null> {
    const envelope = envelopeOf(payload);
    if (!isRecord(envelope) || code(envelope.codEnvio) !== parcel) return null;
    const scans = destinationScans(scanRows(envelope), parcel);
    if (!scans.size) return null;
    const known = this.destinations.get(parcel);
    if (known) return known;
    let country = correosUnitCountry(envelope.codired);
    const timeoutMs = Math.floor(Math.min(DESTINATION_TIMEOUT_MS, remainingMs / 2));
    if (!country && timeoutMs >= 1) {
      try {
        const { bytes } = await fetchBounded(`${EXPEDITION_ENDPOINT}?${new URLSearchParams({ text: parcel, language: 'ES' })}`, {
          signal,
          headers: { Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': this.userAgent },
        }, { provider: 'Correos search', timeoutMs, maxBytes: MAX_RESPONSE_BYTES, fetcher: this.fetcher });
        country = searchedDestination(parseJsonBytes(bytes, 'Correos search'), parcel, scans);
      } catch {
        signal.throwIfAborted();
      }
    }
    if (!country) return null;
    if (this.destinations.size >= MAX_REMEMBERED_DESTINATIONS) this.destinations.delete(this.destinations.keys().next().value!);
    this.destinations.set(parcel, country);
    return country;
  }

  /**
   * The office locator places its search text and lists the offices around it, so the
   * office's own name finds it. The reply is read only for the office of that unit code.
   */
  private async office(codired: string, name: string, signal: AbortSignal, remainingMs: number): Promise<Office | null> {
    const held = this.offices.get(codired);
    if (held && held.until > Date.now()) return held;
    const known = held ? { address: held.address, hours: null } : null;
    const timeoutMs = Math.floor(Math.min(OFFICE_TIMEOUT_MS, remainingMs / 2));
    if (timeoutMs < 1) return known;
    try {
      // The parameters correos.es's map sends to list offices only, over a wider radius.
      const query = new URLSearchParams({ text: name, searchType: 'otros', specialSearch: 'true', sendDelivery: 'OFI',
        distance: String(OFFICE_SEARCH_RADIUS_M) });
      const { bytes } = await fetchBounded(`${OFFICE_SEARCH_ENDPOINT}?${query}`, {
        signal,
        headers: { Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': this.userAgent },
      }, {
        provider: 'Correos office locator',
        timeoutMs,
        maxBytes: MAX_RESPONSE_BYTES,
        fetcher: this.fetcher,
      });
      const office = officeOf(parseJsonBytes(bytes, 'Correos office locator'), codired);
      if (!office) return known;
      this.offices.delete(codired);
      if (this.offices.size >= MAX_REMEMBERED_OFFICES) this.offices.delete(this.offices.keys().next().value!);
      this.offices.set(codired, { ...office, until: Date.now() + OFFICE_KEPT_MS });
      return office;
    } catch {
      signal.throwIfAborted();
      return known;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CorreosSpainTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'correos-spain',
    steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context,
      (readerLanguage(input, ['es', 'pt', 'fr']) ?? 'en').toUpperCase() as CorreosSpainLanguage),
  };
};
