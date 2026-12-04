import { DateTime } from 'luxon';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { FITS_CARGO_MAP, fitsCargoStage } from './status.js';

export const PROVIDER = 'Fits Cargo';
export const CARRIER = 'fits-cargo';
// A waybill's booking and history are a few kilobytes.
export const FITS_CARGO_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
// "2026-03-02 05:40" or "2026-03-02 05:40:00", as the page's script reads it after swapping the space for a T.
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/;

/** A Fits Cargo air waybill as the tracking page's example writes it: 319, a hyphen and the eight-digit serial. */
export function normalizeFitsCargoNumber(raw: string): string {
  const trimmed = typeof raw === 'string' && raw.length <= 64 ? raw.trim() : '';
  const digits = /^[\d\s-]+$/.test(trimmed) ? trimmed.replace(/\D/g, '') : '';
  if (!/^319\d{8}$/.test(digits) || !hasMod7CheckDigit(digits.slice(3))) {
    throw new InvalidInputError(PROVIDER, 'Enter a Fits Cargo air waybill: 319, then eight digits');
  }
  return `319-${digits.slice(3)}`;
}

const text = (value: unknown, max: number): string => {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid field`);
  return clean(String(value), max);
};

/** A row's wall clock to the second, or none when the row gives no date. */
function wallClock(value: unknown): string | undefined {
  const raw = text(value, 40);
  if (!raw) return undefined;
  const match = CLOCK.exec(raw);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  // Luxon rolls an impossible clock over, so only one that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return local;
}

/**
 * The reply of the tracking page's `track-shipments/details` lookup, in the layout its script
 * renders: `booking` (origin and destination airports, weights in kilograms, pieces) and `trackingHistory`,
 * rows of `date`, `note` and `current_location` in no stated order. The reply does not name the
 * waybill. Rows keep their wall clocks: the airports are anywhere on the network and no offset is
 * given. No Fits Cargo reply has been seen, so the rows take the shared wording rules alone.
 */
export function parseFitsCargo(payload: unknown, raw: string): CarrierResult {
  normalizeFitsCargoNumber(raw);
  if (!isRecord(payload) || !('trackingHistory' in payload)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const history = payload.trackingHistory ?? [];
  if (!Array.isArray(history)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  if (history.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  const booking = payload.booking === null || payload.booking === undefined ? null : payload.booking;
  if (booking !== null && !isRecord(booking)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid booking`);

  const seen = new Set<string>();
  const rows = history.flatMap((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(row.date);
    const description = text(row.note, 300);
    // A row without a note says nothing; the page shows a placeholder for it.
    if (!description) return [];
    const location = text(row.current_location, 120);
    const key = JSON.stringify([local ?? '', location, description]);
    if (seen.has(key)) return [];
    seen.add(key);
    const staged = fitsCargoStage(description);
    const event: CarrierEvent = { ...(local ? { local_time: local } : {}), ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    return [{ event, local, index }];
  });
  if (!rows.length) {
    // The page says it found no history; a booking without rows is listed, a reply with neither says nothing sure.
    if (booking) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the waybill without history`, { reason: 'listed' });
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without a booking or history`);
  }
  // Newest first by wall clock, as the page picks its latest row; rows without a date keep their place last.
  rows.sort((left, right) => (right.local ?? '').localeCompare(left.local ?? '') || left.index - right.index);
  const events = rows.map((row) => row.event);
  const latest = events[0]!;
  const staged = leadingScan(events, FITS_CARGO_MAP);
  const stage = staged?.stage as Stage | undefined;
  const weight = booking ? Number(text(booking.actual_gross_weight, 16)) : NaN;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(Number.isFinite(weight) && weight > 0 && weight < 1_000_000 ? { weight_kg: weight } : {}),
    events,
  };
}
