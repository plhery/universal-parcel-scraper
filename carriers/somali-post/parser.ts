import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { somaliPostStage, somaliPostStateStage, somaliPostWording } from './status.js';

export const PROVIDER = 'Somali Post';
export const SOMALI_POST_MAX_BYTES = 512 * 1024;

const MAX_SCANS = 300;
const CODE = /^[A-Z]{3}$/;
const COUNTRY = /^[A-Z]{2}$/;
// A clock with a zone: a `Z` or an offset after the time.
const ZONED = /(?:Z|[+-]\d{2}:?\d{2})$/i;
// A wall clock without one, to the minute or the second, maybe with a fraction.
const WALL = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?(?:\.\d{1,9})?$/;
// The replies for an item the tracker holds no scan of in Somalia.
const NOTHING_YET = new Set(['not found', 'pre-arrival']);

/** The tracking page asks only for UPU S10 item codes whose check digit is right. */
export function normalizeSomaliPostNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Somali Post tracks S10 item codes');
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength: number): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Somali Post returned an invalid ${key}`);
  return clean(value, maxLength);
}

/**
 * A scan's clock. One with a zone is an instant. One without keeps its wall clock: the reply does not say
 * whose it is, and scans of the sending post carry that post's.
 */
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
  throw new SchemaError(PROVIDER, 'Somali Post returned an invalid scan time');
}

interface Scan { event: CarrierEvent; key: number; index: number }

/**
 * One row of `history`: the UPU event code, the event's name, the place and the time. The page shows the
 * event code's own name, else the row's; the row's explanation is a gloss of the code, not news of the item.
 */
function scanOf(row: unknown, index: number): Scan {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Somali Post returned an invalid scan');
  const code = text(row, 'code', 8).toUpperCase();
  if (code && !CODE.test(code)) throw new SchemaError(PROVIDER, 'Somali Post returned an invalid event code');
  const description = text(row, 'status', 200) || somaliPostWording(code) || '';
  if (!description) throw new SchemaError(PROVIDER, 'Somali Post returned a scan without wording');
  const { key, ...clock } = clockOf(text(row, 'timestamp', 40));
  const location = text(row, 'location', 120);
  const staged = somaliPostStage(code || null, description);
  return {
    event: {
      ...clock,
      ...(location ? { location } : {}),
      description,
      ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    },
    key,
    index,
  };
}

/**
 * The reply of the tracking page's `GET /api/track/{number}`. `status` "Not Found" or "Pre-Arrival" with
 * no history is the page's "No tracking update is available": it says the item has not reached Somalia
 * yet, which an unknown code gets too, so it is inconclusive. Otherwise `history` lists the item's scans,
 * with the item's origin and destination and its overall state (`stateCode` 1 to 3).
 */
export function parseSomaliPost(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeSomaliPostNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Somali Post returned an invalid reply');
  const id = text(payload, 'trackingId', 64);
  if (!id) throw new SchemaError(PROVIDER, 'Somali Post returned a reply without the item code');
  if (normalizeTrackingNumber(id) !== number) throw new SchemaError(PROVIDER, 'Somali Post answered for a different item');
  const rows = payload.history ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Somali Post returned an item with invalid scans');
  const status = text(payload, 'status', 80);
  if (NOTHING_YET.has(status.toLowerCase())) {
    if (rows.length) throw new SchemaError(PROVIDER, 'Somali Post returned scans for an item it has not received');
    throw new IndeterminateError(PROVIDER, 'Somali Post shows no tracking in Somalia for the item yet', { reason: 'portal_not_found' });
  }
  if (rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'Somali Post returned an oversized history');

  const seen = new Set<string>();
  const scans: Scan[] = [];
  rows.forEach((row, index) => {
    const scan = scanOf(row, index);
    // A scan the reply lists twice is kept once.
    const identity = JSON.stringify(scan.event);
    if (seen.has(identity)) return;
    seen.add(identity);
    scans.push(scan);
  });
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  // Newest first; scans at the same clock keep the later one in the reply first.
  scans.sort((left, right) => right.key - left.key || right.index - left.index);
  const events = scans.map(({ event }) => event);

  const latest = events[0]!;
  const current = events.find((event) => event.stage);
  const state = current ? undefined : somaliPostStateStage(payload.stateCode);
  const stage = (current?.stage ?? state) as Stage | undefined;
  const destination = text(payload, 'destinationCode', 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(COUNTRY.test(destination) ? { destination_country: destination } : {}),
    events,
  };
}
