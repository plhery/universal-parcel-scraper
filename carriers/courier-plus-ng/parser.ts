/**
 * CourierPlus's public tracker, selfservice.courierplus-ng.com/track-shipment. The page posts
 * `{"tracking_no": [<number>]}` to `client-api.courierplus-ng.com/api/v1/public/track`, which answers
 * `{status, success, message, data}`. The page draws each entry of `data`: its waybill (`awbNo`), its rows
 * (`tracking_status`, newest first: `status`, `location`, `date`), the newest row's origin and destination states and
 * scan date (`scanDate`), who took a delivered parcel (`pod`) and the delivery estimate (`expectedDeliveryDate`). A
 * number the service does not hold leaves `data` empty, with "No data found for the specified shipment numbers". The
 * origin state is not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay, explicitOffsetTime, EXPLICIT_OFFSET_PATTERN } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'CourierPlus';
export const COURIER_PLUS_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page splits its text box at commas or spaces; taken here as one number of 5 to 40 letters, digits and hyphens
// with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-02 05:40:00", or with a T, without seconds or with a fraction.
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]|$)/;
// The answer for a number the service does not hold.
const NO_DATA = /^No data found\b/i;
// No wording of CourierPlus's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A CourierPlus number, upper case and without spaces. */
export function normalizeCourierPlusNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/**
 * A row's clock, as the page reads it with dayjs: an instant when it carries an offset, else a wall clock, which the
 * page shows as written.
 */
function clockOf(value: unknown): { time: string; at: number } | { local_time: string; at: number } {
  const raw = text(value, 40);
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const time = explicitOffsetTime(raw.replace(' ', 'T'));
    if (time) return { time: time.iso, at: time.timestamp };
  }
  const match = WALL_CLOCK.exec(raw);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  const at = Date.parse(`${local}Z`);
  if (!match || Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return { local_time: local, at };
}

/** The estimate's day. The page cuts the estimate at its first full stop and shows the rest as a wall clock. */
function estimateOf(value: unknown): string | null {
  const raw = text(value, 40).split('.')[0]!;
  if (!raw) return null;
  const match = DAY.exec(raw);
  return match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}

/** The service's reply for one number: the shipment's rows newest first. */
export function parseCourierPlusReply(body: string, raw: string): CarrierResult {
  const number = normalizeCourierPlusNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('success' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.success !== true) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(reply.data) || reply.data.length > 20) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.data.length) {
    // Only the service's own answer for an unknown number is not found.
    if (NO_DATA.test(text(reply.message, 200))) throw new NotFoundError(PROVIDER, `${PROVIDER} has no shipment under this number`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} returned no shipment without saying why`);
  }
  if (!reply.data.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid entry`);
  const entries = reply.data as Record<string, unknown>[];
  // The entry for the waybill asked, else the only entry when it names none.
  const named = (entry: Record<string, unknown>) => squeeze(text(entry.awbNo, 64));
  const shipment = entries.find((entry) => named(entry) === number) ?? (entries.length === 1 && !named(entries[0]!) ? entries[0] : undefined);
  if (!shipment) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = shipment.tracking_status ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.status, 300);
    if (!description) continue;
    // The page dates a row by its `date`; the scan date it shows for the newest row stands in when that is missing.
    const { at, ...clock } = clockOf(text(row.date, 40) || row.scanDate);
    const location = text(row.location, 120);
    const key = JSON.stringify([clock, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ at, index: kept.length, event: { ...clock, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first, as the service lists them; rows of one minute keep its order.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  // The page reads these off the first row: "Destination State", and "Delivered to" once the parcel is delivered.
  const first = rows[0] as Record<string, unknown>;
  const state = text(first.destination, 80);
  const signer = stage === 'delivered' ? text(first.pod, 120) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: estimateOf(shipment.expectedDeliveryDate),
    ...(state ? { receiver_address: state } : {}),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
