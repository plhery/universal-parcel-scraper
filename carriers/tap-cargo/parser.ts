/**
 * TAP Air Cargo's e-Tracking. The tracker at tapcargo.com posts `{"AirwayBillNumber":"047<serial>"}` to
 * `/api/cargo/cargo-flight-list?functionName=retrieveCargoETracking`, which answers the cargo system's waybill as JSON
 * under `Awb`: its number (`@num`, as 047-<serial>), origin and destination airports, and the cargo messages
 * (`Segments.Segment`: a sequence, the segment's airports and flight, the message's code, wording, day and time). The
 * page's script reads the flight legs (`Routing.line`: a code, the leg's airports and flight days) instead, which a
 * waybill can carry in place of the messages. A waybill the system does not hold gets HTTP 400 and
 * "Could not find AWB 047-<serial>" under `Awb.ErrorMessage`.
 *
 * Each station writes on its own clock and the reply names no zone, so a message's time is a wall clock.
 */
import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { orderComparableScans } from '../../core/result/order.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'TAP Air Cargo';
export const TAP_CARGO_MAX_BYTES = 512 * 1024;
const PREFIX = '047';
/** The hourly flight plans alone fill hundreds of rows. */
const MAX_EVENTS = 2_000;

/** The labels the tracking page gives each code, in English. */
const LABELS: ReadonlyMap<string, string> = new Map([
  ['FBL', 'Booked'], ['KK', 'Booked'], ['BKD', 'Booked'], ['HK', 'Confirmed'], ['CA', 'Confirmed'],
  ['HLD', 'Booking not confirmed'], ['NA', 'Booking not confirmed'], ['NL', 'Booking not confirmed'],
  ['NN', 'Booking not confirmed'], ['XX', 'Booking not confirmed'], ['LL', 'On hold'], ['WAT', 'On hold'],
  ['UU', 'Unable to book'], ['RCS', 'Received from the dispatcher'], ['FOH', 'Planned for flight'],
  ['PRE', 'Pre-manifested'], ['MAN', 'Manifested'], ['DEP', 'Boarded the flight'], ['ARR', 'Arrived'],
  ['RCF', 'Received from the flight'], ['RCT', 'Received from another Airline'],
  ['TRM', 'To be transferred to another Airline'], ['TFD', 'Transferred to another Airline'],
  ['NFD', 'Recipient notified'], ['AWD', 'Documents delivered to the recipient'], ['CRC', 'Reported to Customs'],
  ['CCD', 'Released by Customs'], ['DIS', 'Discrepancy'], ['DLV', 'Delivered to recipient'],
]);

/** The stage of each code. The booking codes all file a waybill the cargo system holds. */
const STAGES: ReadonlyMap<string, Stage> = new Map([
  ...['FBL', 'KK', 'BKD', 'HK', 'CA', 'HLD', 'NA', 'NL', 'NN', 'XX', 'LL', 'WAT', 'UU'].map((code) => [code, 'registered'] as const),
  ['RCS', 'accepted'], ['FOH', 'accepted'],
  ...['DEP', 'ARR', 'RCF', 'RCT', 'TRM', 'TFD'].map((code) => [code, 'in_transit'] as const),
  ['NFD', 'ready_for_pickup'], ['DLV', 'delivered'],
]);

/** TAP Air Cargo's messages by code, and those that keep the stage before them. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code.toUpperCase()) : undefined),
  gaps: [
    { wording: 'planned for flight', note: 'The cargo system plans the pieces on a flight, hours or days ahead, so it keeps the stage before it.' },
    { code: 'PRE', note: 'The pieces are planned on a flight before it departs, so it keeps the stage before it.' },
    { code: 'MAN', note: 'A flight manifest records an assignment before the departure, so it keeps the stage before it.' },
    { code: 'AWD', note: 'It concerns the papers, not the goods, so it keeps the stage before it.' },
    { code: 'CRC', note: 'The shipment is declared to customs, which neither holds nor releases it.' },
    { code: 'CCD', note: 'Customs releases the goods at the station; collection or the next flight follows, so it keeps the stage before it.' },
    { code: 'DIS', note: 'A count or document mismatch the station records; the goods usually move on, so it keeps the stage before it.' },
  ],
};

/** Codes a station reports on a flight's arrival, so at the segment's arrival airport. */
const ARRIVAL_CODES = new Set(['ARR', 'RCF', 'NFD', 'AWD', 'DLV']);
/** Codes the tracking page places at no airport. */
const UNPLACED_CODES = new Set(['CRC', 'CCD', 'DIS']);
/** Codes a station can stamp with the flight's day although the plane landed the next one. */
const LANDING_CODES = new Set(['ARR', 'RCF']);
/** Stages that end the trip only at the waybill's destination. */
const ARRIVAL_STAGES = new Set<Stage>(['ready_for_pickup', 'delivered']);

interface Trip { origin: string; destination: string }

const text = (value: unknown, max = 120): string => (typeof value === 'string' ? clean(value, max) : '');
const airport = (value: unknown): string => {
  const code = text(value, 10).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : '';
};
const rows = (node: unknown): unknown[] => (Array.isArray(node) ? node : isRecord(node) ? [node] : []);

/** TAP's IATA prefix 047 and an eight-digit serial whose last digit is the remainder by seven of the others. */
export function normalizeTapCargoNumber(raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '';
  const [, serial = ''] = /^(?:047)?(\d{8})$/.exec(compact) ?? [];
  if (!serial || !hasMod7CheckDigit(serial)) {
    throw new InvalidInputError(PROVIDER, 'Enter a TAP Air Cargo air waybill beginning with 047');
  }
  return PREFIX + serial;
}

/** 23SEP26 alone, or with 16:38, as the cargo system writes days and times. */
function wallClock(date: string, time?: string): string | undefined {
  const day = /^(\d{2})([A-Z]{3})(\d{2})$/i.exec(date);
  if (!day) return undefined;
  const month = day[2]!.charAt(0).toUpperCase() + day[2]!.slice(1).toLowerCase();
  if (time === undefined) {
    const parsed = DateTime.fromFormat(`${day[1]}${month}${day[3]}`, 'ddMMMyy', { locale: 'en', zone: 'UTC' });
    return parsed.isValid ? parsed.toFormat('yyyy-MM-dd') : undefined;
  }
  if (!/^\d{2}:\d{2}$/.test(time)) return undefined;
  const parsed = DateTime.fromFormat(`${day[1]}${month}${day[3]} ${time}`, 'ddMMMyy HH:mm', { locale: 'en', zone: 'UTC' });
  return parsed.isValid ? parsed.toFormat("yyyy-MM-dd'T'HH:mm") : undefined;
}

function stageOf(code: string, station: string, { origin, destination }: Trip): Stage | undefined {
  const stage = statusMap.stage(code, '');
  // The next flight's station takes the goods over again, as their first one did.
  if (stage === 'accepted' && origin && station && station !== origin) return 'in_transit';
  // A notice or a delivery away from the waybill's destination is a step on the way.
  if (stage && ARRIVAL_STAGES.has(stage) && destination && station && station !== destination) return 'in_transit';
  return stage;
}

function event(code: string, wording: string, local_time: string, station: string, trip: Trip): CarrierEvent {
  const stage = stageOf(code, station, trip);
  return {
    // A booking can be worded by another code.
    description: (LABELS.has(wording) ? '' : wording) || LABELS.get(code) || code, local_time,
    ...(code ? { provider_code: code } : {}),
    ...(station ? { location: station } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
  };
}

/** A message's day. An arrival after midnight can carry the day its flight left, a day before it landed. */
function messageDay(row: Record<string, unknown>, code: string): string {
  const [day, left, landed] = [text(row.EventDate, 10), text(row.FlightDate, 10), text(row.ArrivalDate, 10)];
  if (!LANDING_CODES.has(code) || day !== left || text(row.EventTime, 10) < text(row.ArrivalTime, 10)) return day;
  const [from, to] = [left, landed].map((date) => Date.parse(`${wallClock(date)}T00:00Z`)) as [number, number];
  return to - from === 86_400_000 ? landed : day;
}

/** What a message says and of which flight: the cargo system plans a flight anew every hour, and counts a load in by lots. */
const messageKey = (row: unknown): string => (isRecord(row)
  ? JSON.stringify([row.StatusCode, row.Status, row.Origin, row.Dest, row.FlightNum, row.FlightDate]) : '');

/** A cargo message, at the airport the code concerns. */
function readMessage(row: unknown, trip: Trip): CarrierEvent {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid message`);
  const code = text(row.StatusCode, 10).toUpperCase();
  const wording = text(row.Status);
  const local_time = wallClock(messageDay(row, code), text(row.EventTime, 10));
  if (!(code || wording) || !local_time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an incomplete message`);
  const station = UNPLACED_CODES.has(code) ? '' : airport(ARRIVAL_CODES.has(code) ? row.Dest : row.Origin);
  return event(code, wording, local_time, station, trip);
}

/** A flight leg's code, dated and placed as the tracking page does: an arrival at its arrival, another at its flight's day. */
function readLeg(row: unknown, trip: Trip): CarrierEvent {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid flight leg`);
  const code = text(row.Status, 10).toUpperCase();
  const arrival = ARRIVAL_CODES.has(code);
  const local_time = (arrival ? wallClock(text(row.ArrivalDate, 10)) : undefined) ?? wallClock(text(row.FlightDate, 10));
  if (!code || !local_time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an incomplete flight leg`);
  const station = UNPLACED_CODES.has(code) ? '' : airport(arrival ? row.FlightDest : row.FlightOrigin);
  return event(code, '', local_time, station, trip);
}

const sequence = (row: unknown): number => (isRecord(row) && typeof row['@sequence'] === 'string' && /^\d+$/.test(row['@sequence'])
  ? Number(row['@sequence']) : Number.NaN);

/** The waybill's messages newest first, or its flight legs when it has no messages. */
export function parseTapCargoReply(body: string, raw: string): CarrierResult {
  const number = normalizeTapCargoNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  const waybill = isRecord(reply) && isRecord(reply.Awb) ? reply.Awb : undefined;
  if (!waybill) throw new SchemaError(PROVIDER, `${PROVIDER} omitted the air waybill`);
  const error = text(waybill.ErrorMessage, 300);
  if (error) {
    // The not-found message names the waybill it looked for; any other message is a refusal.
    const missing = /\bCould not find AWB (\d{3})-?(\d{8})\b/i.exec(error);
    if (missing && missing[1]! + missing[2]! === number) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, missing ? `${PROVIDER} answered for another air waybill` : `${PROVIDER} refused the lookup`);
  }
  const echoed = text(waybill['@num'], 20).replace(/[\s-]/g, '');
  if (echoed !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} returned another air waybill`);
  const trip = { origin: airport(waybill.AwbOrigin), destination: airport(waybill.AwbDestination) };

  const segments = waybill.Segments === '' || waybill.Segments == null ? [] : isRecord(waybill.Segments) ? rows(waybill.Segments.Segment) : null;
  const legs = waybill.Routing === '' || waybill.Routing == null ? [] : isRecord(waybill.Routing) ? rows(waybill.Routing.line) : null;
  if (!segments || !legs || segments.length > MAX_EVENTS || legs.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of messages`);
  }
  // The order the cargo system received the messages is the history's order, as the stations' clocks differ.
  const oldestFirst = segments.length
    ? segments.map((row, index) => ({ row, index })).sort((a, b) => (sequence(a.row) - sequence(b.row)) || (a.index - b.index)).map(({ row }) => row)
    : legs;
  const scans: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of oldestFirst) {
    const scan = segments.length ? readMessage(row, trip) : readLeg(row, trip);
    // A message the system repeats for a flight stands once, at its first time.
    const key = segments.length ? messageKey(row) : JSON.stringify(scan);
    if (seen.has(key)) continue;
    seen.add(key);
    scans.push(scan);
  }
  // One station's messages can reach the system out of turn: its own clock orders those.
  const events = segments.length ? orderComparableScans(scans.reverse(), (scan) => scan.location) : scans.reverse();
  let held: Stage | undefined;
  for (const scan of [...events].reverse()) {
    // The next flight's booking does not take back goods the airline already has.
    if (scan.stage === 'registered' && held) scan.stage = held;
    held = (scan.stage as Stage | undefined) ?? held;
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // A message received after the delivery does not take it back.
  const delivered = events.find((scan) => scan.stage === 'delivered');
  const stage = (delivered ?? leadingScan(events, statusMap))?.stage as Stage | undefined;
  const shown = delivered ?? events[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: shown.description!,
    ...(shown.provider_code ? { provider_code: shown.provider_code } : {}),
    last_update: null,
    last_update_local: shown.local_time!,
    expected_delivery: null,
    events,
  };
}
