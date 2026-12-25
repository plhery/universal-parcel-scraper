import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { isShipglobalUsReference } from '../../core/detection/shipglobalUs.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { scanTime } from '../../core/result/order.js';
import { languageStageStatus } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { shipglobalUsStage } from './status.js';

export const PROVIDER = 'ShipGlobal US';
export const SHIPGLOBAL_US_ENDPOINT = 'https://api.shipglobal.us/api/tracking';

export function normalizeShipglobalUsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^[A-Z0-9]{5,40}$/.test(number)) throw new InvalidInputError(PROVIDER, 'ShipGlobal US needs a shipment reference');
  if (!isShipglobalUsReference(number)) throw new NoHistoryError(PROVIDER, 'The US guest lookup needs its own FFUSA reference', { reason: 'unsupported_reference' });
  return number;
}

function field(row: JsonObject, key: string, optional = false): string {
  const value = row[key];
  if (optional && (value === undefined || value === null || value === '')) return '';
  if (typeof value !== 'string' || value.length > 1000 || !value.trim()) throw new SchemaError(PROVIDER, 'ShipGlobal US returned an invalid tracking field');
  return clean(value);
}

// A checkpoint can carry its description or location as a PHP list instead of a string: ["…"] or {"0": "…"}, and
// an empty one as [] or {}. Such a description is left out, so the checkpoint reads by its code.
function listForm(value: unknown): boolean {
  const items = Array.isArray(value) ? value : isRecord(value) ? Object.entries(value).map(([key, item]) => /^\d+$/.test(key) ? item : undefined) : undefined;
  return items !== undefined && items.length <= 20 && items.every(item => typeof item === 'string' && item.length <= 1000);
}

// A scan's clock is a wall clock without a zone, "2026-07-04 10:20:30", or an instant in UTC, "2026-07-03T01:10:20Z"
// or "2026-07-03T01:10:20.000Z". An older record has the instant on every row; elsewhere a row placed first in the
// list can carry one while newer wall-clock scans follow it.
function clock(value: string): { time: string } | { local_time: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?: ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)|T((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d{1,6})?Z)$/.exec(value);
  if (!match || !calendarDay(Number(match[1]), Number(match[2]), Number(match[3]))) throw new SchemaError(PROVIDER, 'ShipGlobal US returned an invalid scan clock');
  const day = `${match[1]}-${match[2]}-${match[3]}`;
  return match[5] ? { time: `${day}T${match[5]}Z` } : { local_time: `${day}T${match[4]}` };
}

// A wall clock's zone is unknown, so it is surely later than an instant only by more than any zone's offset.
const ZONE_SPAN_MS = 14 * 3_600_000;

function surelyLater(event: CarrierEvent, than: CarrierEvent): boolean {
  const [a, b] = [scanTime(event), scanTime(than)];
  if (!a || !b) return false;
  return a.wall === b.wall ? a.at > b.at : a.at - b.at > ZONE_SPAN_MS;
}

export function parseShipglobalUs(payload: unknown, raw: string, httpStatus = 200): CarrierResult {
  const number = normalizeShipglobalUsNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'ShipGlobal US returned no tracking envelope');
  if (httpStatus === 400 && payload.message === 'Invalid tracking number' && Object.keys(payload).length === 1) {
    // This reply also covers malformed inputs and does not prove shipment absence.
    throw new NoHistoryError(PROVIDER, 'ShipGlobal US has no available history', { reason: 'portal_not_found' });
  }
  if (payload.response !== 'success') {
    const message = typeof payload.message === 'string' ? payload.message.slice(0, 1000) : '';
    if (/rate limit|too many requests/i.test(message)) throw new RateLimitedError(PROVIDER);
    if (/captcha|verification|blocked/i.test(message)) throw new ChallengeError(PROVIDER, 'ShipGlobal US requires verification');
    if (typeof payload.response === 'string') throw new IndeterminateError(PROVIDER, 'ShipGlobal US did not complete the lookup');
    throw new SchemaError(PROVIDER, 'ShipGlobal US returned an invalid tracking envelope');
  }
  if (httpStatus !== 200 || !Array.isArray(payload.data) || payload.data.length !== 1) throw new SchemaError(PROVIDER, 'ShipGlobal US returned no unique shipment');
  const record: unknown = payload.data[0];
  if (!isRecord(record) || typeof record.waybill !== 'string' || record.waybill.length > 64 || normalizeTrackingNumber(record.waybill) !== number) {
    throw new SchemaError(PROVIDER, 'ShipGlobal US returned another shipment');
  }
  // An older record can leave it empty.
  const summary = field(record, 'CurrentStatus', true);
  // Newest first, by index. The list can skip an index: a reply numbered 0, 2, 3, 4 was seen live.
  const keys = Object.keys(record).filter(key => /^\d+$/.test(key)).sort((a, b) => Number(a) - Number(b));
  if (keys.length > 500 || keys.some(key => key.length > 4)) throw new SchemaError(PROVIDER, 'ShipGlobal US changed its checkpoint list');
  if (!keys.length) throw new NoHistoryError(PROVIDER, 'ShipGlobal US returned no dated checkpoints');
  const events: CarrierEvent[] = [], seen = new Set<string>();
  const named = new Set<string>();
  let current: { code: string; event: CarrierEvent } | undefined;
  for (const key of keys) {
    const row = record[key];
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'ShipGlobal US returned an invalid checkpoint');
    const code = field(row, 'status'), wording = listForm(row.description) ? '' : field(row, 'description');
    named.add(normalizeStatusWording(code)); if (wording) named.add(normalizeStatusWording(wording));
    const location = listForm(row.location) ? '' : field(row, 'location', true);
    const description = wording.replace(/\s*https?:\/\/\S+/gi, '').trim() || code;
    const stage = shipglobalUsStage(code);
    const event: CarrierEvent = { ...clock(field(row, 'date')), description, provider_code: code,
      ...(location ? { location } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    // The list runs newest first, so the first checkpoint is current unless a later one is surely newer.
    if (!current || surelyLater(event, current.event)) current = { code, event };
    const dedupKey = JSON.stringify(event);
    if (!seen.has(dedupKey)) { seen.add(dedupKey); events.push(event); }
  }
  // The summary names a checkpoint by its code, or by its wording ("Data Received", "Left JFK airport"): usually the
  // newest, though a newer checkpoint can follow the one it names.
  if (summary && !named.has(normalizeStatusWording(summary))) throw new SchemaError(PROVIDER, 'ShipGlobal US returned a contradictory current status');
  const { code, event: newest } = current!, stage = shipglobalUsStage(code);
  // Its town or state, then its country: "LONDON United Kingdom".
  const destination = typeof record.Destination === 'string' ? clean(record.Destination, 200) : '';
  return { status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: code, last_status_text: newest.description, last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}), expected_delivery: null,
    ...(destination ? { receiver_address: destination } : {}),
    ...(events.length > 100 ? { history_truncated: true } : {}), events: events.slice(0, 100) };
}
