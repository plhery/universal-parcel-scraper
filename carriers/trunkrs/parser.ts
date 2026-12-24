import { DateTime } from 'luxon';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from '../../core/catalog/postcode.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InputRequiredError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isMissedRound, isWayBack, trunkrsCode, trunkrsStage, trunkrsWords } from './status.js';

export const PROVIDER = 'Trunkrs';
// A shipment out for delivery, with its driver's route, is a few kilobytes.
export const TRUNKRS_MAX_BYTES = 512 * 1024;
const NUMBER = /^\d{9}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,79}$/;
const ZONE = 'Europe/Amsterdam';
const SETTLED: ReadonlySet<Stage> = new Set(['delivered', 'returned', 'exception']);
// The current state is written a few milliseconds from the history's row of it.
const SAME_SCAN_MS = 60_000;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A Trunkrs number, nine digits; its tracker takes shops' order references too, which name no parcel by themselves. */
export function normalizeTrunkrsNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Trunkrs numbers have nine digits');
  return number;
}

/** The recipient's postcode as the tracking page's address holds it: in capitals, without spaces. */
export function normalizeTrunkrsPostcode(raw: string | null | undefined): string {
  const postcode = deliveryPostcodeText(raw ?? '');
  if (!postcode) throw new InputRequiredError(PROVIDER, 'the delivery postcode', 'Trunkrs shows a parcel only with its delivery postcode');
  if (!DELIVERY_POSTCODE.test(postcode)) throw new InvalidInputError(PROVIDER, 'Trunkrs requires a valid delivery postcode');
  return postcode.replace(/ /g, '');
}

/** An optional text field; anything but a string or a number is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 200): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `Trunkrs returned an invalid ${key}`);
  return clean(String(value), maxLength);
}

function codeOf(row: Record<string, unknown>, key: string): string {
  const value = text(row, key, 80).toUpperCase();
  if (value && !CODE.test(value)) throw new SchemaError(PROVIDER, `Trunkrs returned an invalid ${key}`);
  return value;
}

interface Scan { code: string; iso: string; at: number }

const stateOf = (code: string): string => code.split(':', 1)[0]!;

/** One state the parcel was put in: its code with the reason of a missed delivery, and its instant. */
function scanOf(row: unknown): Scan {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Trunkrs returned an invalid scan');
  const state = codeOf(row, 'stateName');
  if (!state) throw new SchemaError(PROVIDER, 'Trunkrs returned a scan without its state');
  const at = explicitOffsetTime(text(row, 'setAt', 64));
  if (!at) throw new SchemaError(PROVIDER, 'Trunkrs returned a scan without a valid time');
  return { code: trunkrsCode(state, codeOf(row, 'reasonCode')), iso: at.iso, at: at.timestamp };
}

function rowsOf(payload: Record<string, unknown>, key: string): Scan[] {
  const rows = payload[key] ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, `Trunkrs returned an invalid ${key}`);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Trunkrs returned an oversized history');
  return rows.map(scanOf);
}

/**
 * The states the parcel went through, newest first: its history, its delivery attempts and its current state, each
 * once and with its reason, whichever of them gives it. `current` is the scan of the current state.
 */
function scansOf(payload: Record<string, unknown>): { scans: Scan[]; current: Scan | undefined } {
  const now = payload.currentState;
  if (now !== null && now !== undefined && !isRecord(now)) throw new SchemaError(PROVIDER, 'Trunkrs returned an invalid current state');
  const scans: Scan[] = [];
  const add = (scan: Scan): Scan => {
    const kept = scans.find(({ code, at }) => stateOf(code) === stateOf(scan.code) && Math.abs(at - scan.at) < SAME_SCAN_MS);
    if (!kept) scans.push(scan);
    else if (scan.code.length > kept.code.length) kept.code = scan.code;
    return kept ?? scan;
  };
  for (const scan of [...rowsOf(payload, 'stateHistory'), ...rowsOf(payload, 'deliveryAttempts')]) add(scan);
  const current = now && text(now, 'stateName') ? add(scanOf(now)) : undefined;
  // The reply lists its history from the oldest, so of two scans at one time the later row is the newer.
  return { scans: scans.map((scan, index) => ({ scan, index })).sort((a, b) => b.scan.at - a.scan.at || b.index - a.index).map(({ scan }) => scan), current };
}

const localDay = (at: number): string => DateTime.fromMillis(at).setZone(ZONE).toISODate()!;

/**
 * The delivery window the page shows (`from`, `to`): the slot the parcel is planned in, then the driver's own.
 * None once the parcel is settled, nor one that a missed round or a later scan has left behind.
 */
function estimate(payload: Record<string, unknown>, stage: Stage | undefined, scans: readonly Scan[]):
  Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const slot = payload.timeSlot;
  if (!isRecord(slot) || (stage && SETTLED.has(stage))) return { expected_delivery: null };
  const from = explicitOffsetTime(text(slot, 'from', 64));
  const to = explicitOffsetTime(text(slot, 'to', 64));
  if (!from || !to || from.timestamp > to.timestamp || (scans[0] && to.timestamp < scans[0].at)) return { expected_delivery: null };
  const rounds = scans.map(({ code, at }) => ({ at, stage: isMissedRound(code) ? 'failed_attempt' : trunkrsStage(code)?.stage }));
  if (!isDayAhead(localDay(to.timestamp), rounds, ({ at }) => localDay(at))) return { expected_delivery: null };
  return { expected_delivery_from: from.iso, expected_delivery: to.iso };
}

/** The recipient's address, its street, then its postcode and town, and the country it is in. */
function destinationOf(payload: Record<string, unknown>): Pick<CarrierResult, 'receiver_address' | 'destination_country'> {
  const place = payload.recipientLocation;
  if (place === null || place === undefined) return {};
  if (!isRecord(place)) throw new SchemaError(PROVIDER, 'Trunkrs returned an invalid recipient address');
  const town = [text(place, 'postalCode', 12), text(place, 'city', 80)].filter(Boolean).join(' ');
  const address = [text(place, 'address'), town].filter(Boolean).join('\n');
  const country = countryCode(place.country);
  return { ...(address ? { receiver_address: address } : {}), ...(country ? { destination_country: country } : {}) };
}

/**
 * The service's reply for one number and postcode. It answers a wrong pair with a 401 the adapter reads, so a
 * reply here is a shipment, which must bear the number asked. Its states, delivery window, sender, recipient,
 * the recipient's note for the driver and the neighbour who took the parcel are read; the driver's position,
 * stops and route, the staff's sorting notes and the coordinates are not.
 */
export function parseTrunkrs(payload: unknown, raw: string): CarrierResult {
  const number = normalizeTrunkrsNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Trunkrs returned an invalid shipment');
  const answered = text(payload, 'trunkrsNr', 64);
  if (!answered) throw new SchemaError(PROVIDER, 'Trunkrs returned a shipment without its number');
  if (answered !== number) throw new IndeterminateError(PROVIDER, 'Trunkrs answered for another shipment');

  const { scans, current } = scansOf(payload);
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  const neighbour = isRecord(payload.currentState) ? text(payload.currentState, 'neighbourName', 120) : '';
  const nextDoor = isRecord(payload.currentState) ? text(payload.currentState, 'neighbourAddressLine') : '';
  const events = scans.map((scan): CarrierEvent => {
    const staged = trunkrsStage(scan.code);
    // Where the neighbour who took the parcel lives, which the page shows with their name.
    const where = scan.code === 'SHIPMENT_DELIVERED_TO_NEIGHBOR' && nextDoor ? ` (${nextDoor})` : '';
    return { time: scan.iso, description: `${trunkrsWords(scan.code)}${where}`, provider_code: scan.code,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}), ...(isWayBack(scan.code) ? { return_state: 'under_way' as const } : {}) };
  });
  // The page goes by the current state; one that only changes the delivery leaves the parcel where its last scan put it.
  const shown = events[current ? scans.indexOf(current) : 0]!;
  const staged = shown.stage ? shown : events.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const sender = text(payload, 'merchantName', 120) || text(payload, 'senderName', 120);
  const recipient = text(payload, 'recipientName', 120);
  const note = clean(payload.remark, 300);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: shown.description ?? null,
    last_update: events[0]!.time ?? null,
    ...estimate(payload, stage, scans),
    ...(stage === 'delivered' && staged?.time ? { delivered_at: staged.time } : {}),
    ...(stage === 'delivered' && neighbour ? { signed_by: neighbour } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...destinationOf(payload),
    ...(note ? { delivery_note: note } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
