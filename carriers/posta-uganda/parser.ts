import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { postaUgandaLabel, postaUgandaStage } from './status.js';

export const PROVIDER = 'Posta Uganda';
export const POSTA_UGANDA_MAX_BYTES = 512 * 1024;

const MAX_ITEMS = 20;
const MAX_SCANS = 300;
const CODE = /^[A-Z][A-Z_]{1,39}$/;
// A clock with a zone: a `Z` or an offset after the time.
const ZONED = /(?:Z|[+-]\d{2}:?\d{2})$/i;
// A wall clock without one, to the minute or the second, maybe with a fraction.
const WALL = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?(?:\.\d{1,9})?$/;
const NO_DETAILS = 'no details found';

/** The adapter asks only for UPU S10 item codes whose check digit is right. */
export function normalizePostaUgandaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Posta Uganda tracks S10 item codes');
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength: number): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Posta Uganda returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A scan's clock: one with a zone is an instant, one without keeps its wall clock. */
function clockOf(value: string): Pick<CarrierEvent, 'time' | 'local_time'> & { key: number } {
  if (ZONED.test(value)) {
    const parsed = DateTime.fromISO(value, { setZone: true });
    if (parsed.isValid && parsed.year >= 2000) return { time: parsed.toUTC().toISO({ suppressMilliseconds: true }), key: parsed.toMillis() };
  } else {
    const parts = WALL.exec(value);
    const wall = parts ? `${parts[1]}T${parts[2]}:${parts[3] ?? '00'}` : '';
    const parsed = wall ? DateTime.fromISO(wall, { zone: 'UTC' }) : null;
    if (parsed?.isValid && parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") === wall && parsed.year >= 2000) return { local_time: wall, key: parsed.toMillis() };
  }
  throw new SchemaError(PROVIDER, 'Posta Uganda returned an invalid scan time');
}

interface Scan { event: CarrierEvent; key: number; index: number }

/** One of `details`: a status, its description and its time. The page leaves out one without a status. */
function scanOf(row: unknown, index: number): Scan | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Posta Uganda returned an invalid scan');
  const code = text(row, 'status', 40).toUpperCase();
  if (!code) return null;
  if (!CODE.test(code)) throw new SchemaError(PROVIDER, 'Posta Uganda returned an invalid status');
  const description = text(row, 'description', 200) || postaUgandaLabel(code);
  const { key, ...clock } = clockOf(text(row, 'createdAt', 40));
  const staged = postaUgandaStage(code, description);
  return {
    event: { ...clock, description, provider_code: code, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) },
    key,
    index,
  };
}

/** The mail item the reply gives for the code: its own, when it names one. */
function itemOf(data: unknown, number: string): Record<string, unknown> {
  const items = Array.isArray(data) ? data : [data];
  if (!items.length || items.length > MAX_ITEMS || !items.every(isRecord)) throw new SchemaError(PROVIDER, 'Posta Uganda returned an invalid mail item');
  const named = items.filter((item) => text(item, 'trackingNumber', 64));
  const own = named.filter((item) => normalizeTrackingNumber(text(item, 'trackingNumber', 64)) === number);
  if (own.length === 1) return own[0]!;
  if (named.length) throw new SchemaError(PROVIDER, 'Posta Uganda answered for a different item');
  // A reply that names no item is bound to the code by the request alone; several of them are not.
  if (items.length === 1) return items[0]!;
  throw new SchemaError(PROVIDER, 'Posta Uganda returned several mail items for the code');
}

/**
 * The reply of e-Posta's `PUT /mail/tracking/{number}`: `{ error, message, data, status }`. "No
 * Details Found" without data is not found. `data` is the mail item, or a list of them, with its
 * `mailGroup` and its `details`. The page does not track an ordinary item online.
 */
export function parsePostaUganda(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizePostaUgandaNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Posta Uganda returned an invalid reply');
  const data = payload.data;
  if (data === null || data === undefined) {
    if (text(payload, 'message', 200).toLowerCase() === NO_DETAILS) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'Posta Uganda returned a reply without the mail item');
  }
  const item = itemOf(data, number);
  if (text(item, 'mailGroup', 40).toUpperCase() === 'ORDINARY') {
    throw new NoHistoryError(PROVIDER, 'Posta Uganda does not track ordinary mail online', { reason: 'listed' });
  }
  const rows = item.details ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Posta Uganda returned an item with invalid scans');
  if (rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'Posta Uganda returned an oversized history');

  const seen = new Set<string>();
  const scans: Scan[] = [];
  rows.forEach((row, index) => {
    const scan = scanOf(row, index);
    if (!scan) return;
    // A scan the reply lists twice is kept once.
    const identity = JSON.stringify(scan.event);
    if (seen.has(identity)) return;
    seen.add(identity);
    scans.push(scan);
  });
  // The tracker holds the item, without a scan to show.
  if (!scans.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; scans at the same clock keep the later one in the reply first.
  scans.sort((left, right) => right.key - left.key || right.index - left.index);
  const events = scans.map(({ event }) => event);
  const latest = events[0]!;
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
