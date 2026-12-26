import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { plannedEvent, plannedEvents } from '../../core/result/planned.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { plannedDeparture, templateRow, tipTopStage } from './status.js';

export const PROVIDER = 'TipTop';
export const CARRIER = 'tiptop';
export const TIPTOP_MAX_BYTES = RTB56_MAX_BYTES;
// YHC or YH, twelve digits and CN.
const NUMBER = /^YHC?\d{12}CN$/;
// A town in the United States in a row's own words, whole or cut short: "【MISSION， TX 78573】", "【MCALLEN TX DISTRIBUT】".
const US_TOWN = /【[^】]*[A-Z]{4}[^】]*】/;
// The town of such a row when it closes with its state and ZIP Code.
const US_TOWN_ZIP = /【([^】，,]{2,60})\s*[，,]\s*([A-Z]{2}) (\d{5})】/;

/** A TipTop parcel number; anything else is not one its tracker is asked about. */
export function normalizeTipTopNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'TipTop parcel numbers are YHC or YH, twelve digits and CN');
  return number;
}

const CHINA_OFFSET = '+08:00';

const words = (row: Record<string, unknown>) => rtb56Text(row, 'track_description', PROVIDER);

/**
 * Whether a row's stated offset is the one its clock is on. The rows of the Chinese-worded carrier of a line to the
 * United States state China's there too, on their town's clock, and some of them name no place: only the tracker's own
 * rows, which carry a code, and those with a place outside the United States are believed with that offset.
 */
function statesItsOffset(row: Record<string, unknown>): boolean {
  if (rtb56Text(row, 'gmt_offset', PROVIDER, 16) !== CHINA_OFFSET || rtb56Text(row, 'track_code', PROVIDER, 16)) return true;
  const place = rtb56Text(row, 'track_location', PROVIDER, 120);
  return place !== '' && place !== 'US' && !US_TOWN.test(words(row));
}

/** A row that names its town only in its words, with that town as its place. */
function placed(row: unknown): unknown {
  if (!isRecord(row) || rtb56Text(row, 'track_location', PROVIDER, 120)) return row;
  const town = US_TOWN_ZIP.exec(words(row));
  return town ? { ...row, track_location: `${town[1]!.trim()}, ${town[2]} ${town[3]}` } : row;
}

/**
 * The reply of the tracker's `Service.ashx` lookup for one number: `data` holds an entry per number, with the rows
 * newest first. Only the entry whose `server_hawbcode` is the whole number asked is read; the shop's order reference,
 * the next forwarder's number and the state the tracker sums the parcel up in never are. The rows the tracker writes
 * from a plan (`templateRow`, `plannedDeparture`) stay as `planned_events` whatever their clocks: the parcel's scans are the others.
 */
export function parseTipTop(payload: unknown, raw: string): CarrierResult {
  const number = normalizeTipTopNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  const listed = rtb56Scans(rows.map(placed), PROVIDER, tipTopStage, { offsets: statesItsOffset });
  const departure = plannedDeparture(listed);
  const held = listed.filter((event) => templateRow(event.description!) || departure.includes(event));
  const events = listed.filter((event) => !held.includes(event));
  const ahead = held.length ? { written_ahead: [...new Set(held.map((event) => (event.time ?? event.local_time)!))],
    planned_events: plannedEvents(held.map(plannedEvent)) } : null;
  const newest = events[0];
  if (!newest) {
    throw new NoHistoryError(PROVIDER, 'TipTop lists only the rows it writes from a plan', {
      reason: 'written_ahead', writtenAhead: ahead!.written_ahead, plannedEvents: ahead!.planned_events });
  }
  const staged = events.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...rtb56SignedBy(item, events, stage),
    events,
    ...(ahead ?? {}),
  };
}
