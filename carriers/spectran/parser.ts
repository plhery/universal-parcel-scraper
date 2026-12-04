import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { spectranStage, spectranStatusText } from './status.js';

export const PROVIDER = 'spectran';
// A number answers one or a few rows of a few hundred bytes.
export const SPECTRAN_MAX_BYTES = 256 * 1024;

// The tracker's box takes up to twenty characters, which its script upper-cases.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,20}$/;
// "2026-01-05 14:30:00": the database's wall clock, which the page shows without converting it.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?)?$/;
const MAX_ROWS = 50;

/** A number for Spectran's tracker: a PRO number, as the tracker's box takes it. */
export function normalizeSpectranNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 40 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Enter the Spectran PRO number');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** The rows of one `/api/track` reply. No row is the page's "No shipment found". */
export function spectranRows(payload: unknown): Record<string, unknown>[] {
  if (!isRecord(payload) || !Array.isArray(payload.rows) || payload.rows.length > MAX_ROWS) return invalid('Spectran returned an unreadable reply');
  return payload.rows.map((row) => (isRecord(row) ? row : invalid('Spectran returned an invalid row')));
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '');

/** A database time on its wall clock; midnight is a date alone, as the page shows it. */
function clockOf(value: unknown, what: string): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  const parts = CLOCK.exec(raw);
  const day = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !day) return invalid(`Spectran returned an invalid ${what}`);
  if (parts[4] === undefined || (parts[4] === '00' && parts[5] === '00')) return day;
  return `${day}T${parts[4]}:${parts[5]}:${parts[6] ?? '00'}`;
}

const place = (city: unknown, state: unknown) => [text(city), text(state)].filter(Boolean).join(', ');

/**
 * Reads the row of the requested PRO number. The page shows a shipment's pickup, its service,
 * its scheduled or actual delivery and its two cities; it gives no scans in between and no zone,
 * so times keep their wall clock.
 */
export function parseSpectran(payload: unknown, number: string): CarrierResult {
  const rows = spectranRows(payload).filter((row) => normalizeTrackingNumber(text(row.proNbr)) === number);
  // A BOL number, or a reply for another shipment, answers rows under another PRO.
  if (rows.length !== 1) throw new IndeterminateError(PROVIDER, rows.length ? 'Spectran lists several shipments under this number' : 'Spectran answered for another shipment');
  const row = rows[0]!;
  const code = text(row.status);
  if (!/^[a-z_]{1,30}$/.test(code)) return invalid('Spectran returned an invalid status');
  const pickup = clockOf(row.pickupDate, 'pickup date');
  const delivered = code === 'delivered' ? clockOf(row.deliveredAt, 'delivery time') : undefined;
  const scheduled = code === 'delivered' ? undefined : clockOf(row.scheduledDelivery, 'scheduled delivery')?.slice(0, 10);
  const origin = place(row.originCity, row.originState), destination = place(row.destCity, row.destState);
  const service = text(row.service);
  const events: CarrierEvent[] = [];
  if (delivered) {
    events.push({ local_time: delivered, description: 'Delivered', provider_code: 'delivered', stage: 'delivered', stage_source: 'carrier_map',
      ...(destination ? { location: destination } : {}) });
  }
  if (pickup) {
    events.push({ local_time: pickup, description: 'Picked up', stage: 'accepted', stage_source: 'carrier_map', ...(origin ? { location: origin } : {}) });
  }
  const stage = spectranStage(code);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: code,
    last_status_text: spectranStatusText(code) ?? code,
    last_update: null,
    ...(events[0]?.local_time ? { last_update_local: events[0].local_time } : {}),
    expected_delivery: scheduled ?? null,
    ...(service ? { service_name: service } : {}),
    summary_only: true,
    events,
  };
}
