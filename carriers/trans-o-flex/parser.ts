import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { windowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, countryCode, isoTime } from '../../core/time/index.js';
import { clean, cleanScalar, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isTransOFlexDelivery, transOFlexProgress, transOFlexStage } from './status.js';

export const PROVIDER = 'trans-o-flex';
// A detailed shipment carries its packages' temperature curves, which can run to a few hundred kilobytes.
export const TRANS_O_FLEX_MAX_BYTES = 2 * 1024 * 1024;
export const TRANS_O_FLEX_ZONE = 'Europe/Berlin';

/**
 * The numbers the tracker takes: a shipper's ten-digit reference, the label barcode's seventeen
 * digits, or the whole twenty-four-digit barcode, which ends in 49 and the delivery postcode.
 */
const NUMBER = /^(?:\d{10}|\d{17}|\d{24})$/;
const BARCODE_WITH_POSTCODE = /^\d{17}49(\d{5})$/;
// What `moment()` reads in the tracker's script: an ISO date and clock, with or without an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/;
const DAY = /\b(\d{2})\.(\d{2})\.(\d{4})\b(?:\s+(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})\b)?/;
// The places of the tracker's `serviceMask` that name a service, by the names its filters give them.
const SERVICES: readonly (readonly [number, string])[] = [[15, 'ThermoMed'], [23, 'Ambient'],
  [5, 'Plus8'], [45, 'Plus9'], [2, 'Plus10'], [11, 'Plus12'], [20, 'Plus17']];
const NOT_FOUND = /keine Sendungsdaten gefunden/i;
const ASKS_ADDRESS = /mehrfach vergeben|Postleitzahl und Hausnummer/i;
const THROTTLED = /zu viele|too many|rate limit/i;
// The code of the one row the service writes while it has not received the shipment: no scan, dated at the lookup itself.
const ANNOUNCED = 'DEFAULT';
const MAX_SHIPMENTS = 50;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const SETTLED: ReadonlySet<Stage> = new Set(['delivered', 'returned']);

/** A number as trans-o-flex's tracker takes it; anything else is not one it issues. */
export function normalizeTransOFlexNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) {
    throw new InvalidInputError(PROVIDER, 'trans-o-flex tracks a ten-digit reference or the seventeen or twenty-four digits of its barcode');
  }
  return number;
}

/** The delivery postcode a twenty-four-digit barcode ends in, after 49; null for any other number. */
export function transOFlexBarcodePostcode(number: string): string | null {
  return BARCODE_WITH_POSTCODE.exec(number)?.[1] ?? null;
}

type Scan = CarrierEvent & { time: string; description: string };

/** A scan's clock: an instant where the reply gives an offset, else a wall clock on the carrier's. */
function scanTime(value: unknown): { time: string; timestamp: number; local?: string } {
  if (typeof value === 'number' && Number.isInteger(value)) {
    // `moment()` reads a number as milliseconds since the epoch.
    const instant = DateTime.fromMillis(value, { zone: 'utc' });
    if (instant.isValid && instant.year >= 2001 && instant.year <= 2100) {
      return { time: instant.toISO({ suppressMilliseconds: true }), timestamp: instant.toMillis() };
    }
  }
  const match = CLOCK.exec(clean(value, 40));
  if (match) {
    const [, year, month, day, hour, minute, second = '00', offset] = match;
    const wall = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
    // Luxon rolls an impossible clock over, so only one that reads back unchanged is kept.
    const read = DateTime.fromISO(wall, { zone: 'utc' });
    if (read.isValid && read.toFormat("yyyy-MM-dd'T'HH:mm:ss") === wall && read.year >= 2001 && read.year <= 2100) {
      if (offset) {
        const stated = DateTime.fromISO(`${wall}${offset === 'Z' ? 'Z' : offset.replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2')}`, { setZone: true });
        if (stated.isValid) return { time: stated.toISO({ suppressMilliseconds: true }), timestamp: stated.toMillis() };
      } else {
        const local = isoTime(wall, TRANS_O_FLEX_ZONE);
        if (local) return { time: local.iso, timestamp: local.timestamp, local: wall };
      }
    }
  }
  throw new SchemaError(PROVIDER, 'trans-o-flex returned a scan with an unreadable time');
}

/**
 * One row of the shipment's history, as the tracker lists it: `date`, `location` and
 * `description`, with the scan's `code`.
 */
function scan(row: unknown): Scan {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'trans-o-flex returned an unreadable scan');
  const description = textFromHtml(row.description, 200);
  if (!description) throw new SchemaError(PROVIDER, 'trans-o-flex returned a scan without a description');
  const { time, local } = scanTime(row.date);
  const code = cleanScalar(row.code, 20);
  const location = clean(row.location, 100);
  const staged = transOFlexStage(code, description);
  return {
    time, ...(local ? { local_time: local, time_zone: TRANS_O_FLEX_ZONE, time_zone_basis: 'carrier' } : {}),
    description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
}

/** The numbers a shipment names: its reference, its ident code and its packages' barcodes. */
function identities(shipment: Record<string, unknown>): string[] {
  const packages = [shipment.packageList, shipment.packageDetailList].flatMap((list): unknown[] => Array.isArray(list) ? list as unknown[] : []);
  return [shipment.refNumber, shipment.identCode, ...packages.map((item): unknown => isRecord(item) ? item.barcode : item)]
    .map((value) => cleanScalar(value, 64)).filter(Boolean).map((value) => normalizeTrackingNumber(value));
}

/** Whether a number the shipment names is the one asked, the barcode's seventeen digits standing for the whole. */
function names(identity: string, number: string): boolean {
  if (identity === number) return true;
  const head = (value: string) => (BARCODE_WITH_POSTCODE.test(value) ? value.slice(0, 17) : null);
  return head(identity) === number || head(number) === identity;
}

/** The refusal a reply that is not a list of shipments stands for. */
function failure(payload: Record<string, unknown>): Error {
  const message = textFromHtml(payload.message, 300);
  // The same notice answers an unknown number and a known one with another address.
  if (NOT_FOUND.test(message)) {
    return new IndeterminateError(PROVIDER, 'trans-o-flex shows nothing for that number, postcode and house number', { reason: 'portal_not_found' });
  }
  // The lookup always sends both, so asking for them means it no longer takes them as sent.
  if (ASKS_ADDRESS.test(message)) return new SchemaError(PROVIDER, 'trans-o-flex asked for the postcode and house number it was sent');
  if (THROTTLED.test(message)) return new RateLimitedError(PROVIDER, undefined, 'trans-o-flex refused more lookups for now');
  return new IndeterminateError(PROVIDER, 'trans-o-flex did not complete the lookup');
}

/** The day the shipment's delivery window names, and its hours when it gives them ("Zustelldatum: …", "Zustellzeitfenster: … Uhr"), or null. */
function expectedWindow(window: unknown): string | null {
  const match = DAY.exec(clean(window, 120));
  const day = match ? calendarDay(Number(match[3]), Number(match[2]), Number(match[1])) : null;
  return match?.[4] ? windowEstimate(`${day} ${match[4]}`, `${day} ${match[5]}`).expected_delivery ?? day : day;
}

/** The services the shipment's mask of ones and zeros switches on. */
function serviceOf(mask: unknown): string {
  const bits = clean(mask, 200);
  return SERVICES.filter(([place]) => bits[place] === '1').map(([, name]) => name).join(', ');
}

/** The recipient's block: its name, and the street and house number above the postcode and town. */
function recipientOf(shipment: Record<string, unknown>): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'destination_country'> {
  const receiver = isRecord(shipment.receiver) ? shipment.receiver : {};
  const address = isRecord(receiver.address) ? receiver.address : {};
  const line = (...parts: unknown[]) => parts.map((part) => cleanScalar(part, 100)).filter(Boolean).join(' ');
  const name = clean(receiver.name123, 120);
  const lines = [line(address.street, address.houseNumber), line(address.postalcode, address.city)].filter(Boolean).join('\n');
  const country = countryCode(clean(address.country, 60));
  return { ...(name ? { receiver_name: name } : {}), ...(lines ? { receiver_address: lines } : {}),
    ...(country ? { destination_country: country } : {}) };
}

/** The one shipment the reply holds for the number: alone, or the only one of several naming it. */
function shipmentFor(list: unknown[], number: string): Record<string, unknown> {
  if (list.length > MAX_SHIPMENTS) throw new SchemaError(PROVIDER, 'trans-o-flex returned too many shipments');
  const shipments = list.map((item) => isRecord(item) ? item : null);
  if (shipments.some((item) => !item)) throw new SchemaError(PROVIDER, 'trans-o-flex returned an unreadable shipment');
  // The lookup binds the whole number, postcode and house number, so a lone shipment is the one asked.
  if (shipments.length === 1) return shipments[0]!;
  const matching = shipments.filter((shipment) => identities(shipment!).some((identity) => names(identity, number)));
  if (matching.length !== 1) {
    throw new IndeterminateError(PROVIDER, 'trans-o-flex holds several shipments for this number and address', { reason: 'several_parcels' });
  }
  return matching[0]!;
}

/**
 * The reply of `GET insight.tof.de/tracking/v2/shipments` for one number, delivery postcode and
 * house number: `{ shipments: [...] }`. The tracker shows a lone shipment, lets the visitor pick one
 * of several, and alerts for none. A shipment's `progress.code` is one of the tracker's five steps,
 * and `eventList.list` its scans, newest first.
 */
export function parseTransOFlex(payload: unknown, raw: string): CarrierResult {
  const number = normalizeTransOFlexNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'trans-o-flex returned an invalid reply');
  if (!Array.isArray(payload.shipments)) {
    if (payload.type === 'error' && typeof payload.message === 'string') throw failure(payload);
    throw new SchemaError(PROVIDER, 'trans-o-flex returned no shipments');
  }
  // The tracker alerts that nothing matches its parameters, as for the notice above.
  if (payload.shipments.length === 0) {
    throw new IndeterminateError(PROVIDER, 'trans-o-flex shows nothing for that number, postcode and house number', { reason: 'portal_not_found' });
  }
  const shipment = shipmentFor(payload.shipments, number);

  const progress = shipment.progress === null || shipment.progress === undefined ? undefined : shipment.progress;
  if (progress !== undefined && !isRecord(progress)) throw new SchemaError(PROVIDER, 'trans-o-flex returned an unreadable progress');
  const step = transOFlexProgress(progress?.code);
  const history = shipment.eventList === null || shipment.eventList === undefined ? { list: [] } : shipment.eventList;
  const rows = isRecord(history) ? history.list ?? [] : null;
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'trans-o-flex returned an unreadable history');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'trans-o-flex returned an oversized history');

  // Beside other rows, only its own words tell the notice: a scan under that code stays a scan.
  const announced = (row: unknown): row is Record<string, unknown> => isRecord(row) && cleanScalar(row.code, 20) === ANNOUNCED
    && (rows.length === 1 || transOFlexStage(ANNOUNCED, textFromHtml(row.description, 200))?.stage === 'registered');
  const notice = textFromHtml(rows.find(announced)?.description, 200);
  const seen = new Set<string>();
  const scans = rows.filter((row) => !announced(row)).map(scan).map((event, index) => ({ event, index, timestamp: Date.parse(event.time) }))
    .filter(({ event }) => {
      const key = JSON.stringify([event.time, event.description, event.location ?? '', event.provider_code ?? '']);
      return !seen.has(key) && Boolean(seen.add(key));
    });
  // Newest first, as the tracker lists them; scans at one instant keep the reply's order.
  const events = scans.sort((a, b) => b.timestamp - a.timestamp || a.index - b.index).map(({ event }) => event);
  const awaited = events.length || step || !notice ? null : transOFlexStage(ANNOUNCED, notice);
  if (!events.length && !step && !awaited) throw new NoHistoryError(PROVIDER, 'trans-o-flex lists the shipment without scans', { reason: 'listed' });

  // The tracker's step is the shipment's state; without one, the newest scan with a stage.
  const stagedScan = events.find((event) => event.stage);
  const staged = step ? { stage: step.stage, source: 'carrier_map' }
    : stagedScan ? { stage: stagedScan.stage as Stage, source: stagedScan.stage_source! } : awaited ?? undefined;
  const stage = staged ? staged.stage : undefined;
  const newest = events[0];
  // The tracker dates the delivery by the newest scan with a delivery code.
  const delivery = stage === 'delivered' ? events.find((event) => isTransOFlexDelivery(event.provider_code ?? '')) : undefined;
  const expected = stage && SETTLED.has(stage) ? null : expectedWindow(shipment.timeWindow);
  const sender = clean(shipment.sender, 120);
  const service = serviceOf(shipment.serviceMask);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    last_status_text: newest?.description ?? step?.wording ?? (notice || null),
    last_update: newest?.time ?? null,
    ...(newest?.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: expected,
    ...(delivery ? { delivered_at: delivery.time } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(service ? { service_name: service } : {}),
    ...recipientOf(shipment),
    ...(events.length ? {} : { summary_only: true }),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
