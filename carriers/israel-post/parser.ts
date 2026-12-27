import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { languageStageStatus } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { israelPostStage } from './status.js';

export const PROVIDER = 'Israel Post';
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/**
 * The thirteen characters its search page asks for, letters and digits together: postal S10
 * items, including imports, with a valid check digit, Israel Post's domestic courier
 * identifiers, and the other layouts its tracker follows, such as a partner's number for a
 * parcel it delivers.
 */
export function normalizeIsraelPostNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(number) ? isValidS10TrackingNumber(number) : /^(?=.*\d)(?=.*[A-Z])[A-Z\d]{13}$/.test(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Israel Post requires a thirteen-character item number');
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) {
    throw new SchemaError(PROVIDER, 'Israel Post returned invalid scan text');
  }
  return clean(value, 500);
}

/**
 * The portal writes a row as "<office>, <town> - <words>" and keeps the comma and the dash when the office or the town
 * is missing (", - <words>", "TEL-AVIV, - <words>"): the row's place, without a missing part, and its words.
 */
export function israelPostRow(status: string): { description: string; location?: string } {
  const parts = /^((?:(?! - )[^,])*),(.*?)\s+-\s+(\S[\s\S]*)$/.exec(status);
  if (!parts) return { description: status };
  const location = [parts[1]!, parts[2]!].map((part) => part.trim()).filter(Boolean).join(', ');
  return { description: parts[3]!, ...(location ? { location } : {}) };
}

/**
 * The office an item waits at or was collected from, then its town: a row that names one of the two alone doesn't say which.
 * A delivery whose own row names another place than the wait's leaves it open.
 */
function pickupPointOf(events: readonly CarrierEvent[]): string | undefined {
  const [newest] = events;
  const waits = newest?.stage === 'ready_for_pickup' || (newest?.stage === 'delivered' && lastMovement(events.slice(1)) === 'ready_for_pickup')
    ? events.find((event) => event.stage === 'ready_for_pickup') : undefined;
  const [office, town] = waits?.location?.split(/, (.+)$/) ?? [];
  return office && town && (newest?.location ?? waits?.location) === waits?.location ? `${office}\n${town}` : undefined;
}

/** The native guest read returns an identity and Maslul, newest first. */
export function parseIsraelPost(payload: unknown, raw: string): CarrierResult {
  const number = normalizeIsraelPostNumber(raw);
  if (!isRecord(payload) || typeof payload.ItemCode !== 'string' || !/^[A-Z0-9]{13}$/i.test(payload.ItemCode)) {
    throw new SchemaError(PROVIDER, 'Israel Post returned no item identity');
  }
  if (payload.ItemCode.toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'Israel Post answered for another item');
  const rows = payload.Maslul;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Israel Post returned an invalid history');
  // The service echoes unknown identifiers with a default category. That shell
  // establishes neither a shipment nor definite absence from the postal network.
  if (!rows.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'portal_not_found' });
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row) || !Number.isInteger(row.CategoryCode) || ((row.CategoryCode as number) < 0 || (row.CategoryCode as number) > 9999)) {
      throw new SchemaError(PROVIDER, 'Israel Post returned an invalid event category');
    }
    const written = typeof row.StatusDate === 'string' ? paddedDate(row.StatusDate) : '';
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(written)) {
      throw new SchemaError(PROVIDER, 'Israel Post returned an event without its day');
    }
    const date = DateTime.fromFormat(written, 'dd/MM/yyyy', { zone: 'UTC' });
    if (!date.isValid) throw new SchemaError(PROVIDER, 'Israel Post returned an invalid event day');
    const code = String(row.CategoryCode);
    const { description, location } = israelPostRow(text(row.Status));
    const event: CarrierEvent = { local_time: date.toISODate(), ...(location ? { location } : {}), description, provider_code: code };
    const stage = israelPostStage(code, description);
    if (stage) Object.assign(event, { stage, stage_source: 'carrier_map' });
    const identity = JSON.stringify(event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    events.push(event);
  }
  // Preserve the server's order within a day; there is no time of day to infer.
  events.sort((a, b) => String(b.local_time).localeCompare(String(a.local_time)));
  const address = clean(payload.DeliveryAddress, 240);
  const sender = clean(payload.SenderName, 120);
  const service = clean(payload.SugSherut, 80);
  const newest = events[0]!;
  const stage = israelPostStage(newest.provider_code!, newest.description);
  const point = pickupPointOf(events);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description!, last_update: null, last_update_local: newest.local_time,
    expected_delivery: null, ...(/[\p{L}\d]/u.test(address) ? { receiver_address: address } : {}),
    ...(/\p{L}/u.test(sender) ? { sender_name: sender } : {}), ...(/\p{L}/u.test(service) ? { service_name: service } : {}),
    ...(point ? { pickup_point: point } : {}), events: events.slice(0, MAX_EVENTS),
    // The carrier warns that registered-item tracking covers its domestic leg.
    // Let enabled providers supplement the history, including foreign scans.
    history_truncated: true,
  };
}
