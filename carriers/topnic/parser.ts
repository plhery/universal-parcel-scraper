/**
 * Topnic's order tracking page on topnic.com.hk. The page at `/order-tracking/<number>` asks
 * `oms-api.topnic.com.hk/api/delivery/tracking?trackingNumber=<number>`, which answers `{success, trackingEvent}`. The
 * page draws `trackingEvent`: its order number (`orderId`), its Topnic number (`topnicTracking`), the countries it ships
 * from and to, and its rows (`trackingEventDetails`: `deliveryDateTime`, `trackingStatus`, `deliveryDescription`),
 * newest first. A number the service does not hold leaves `trackingEvent` null, which the page answers with "No tracking
 * data found." The country it ships to is read; the one it ships from is not.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode, epochMillisTime, explicitOffsetTime, EXPLICIT_OFFSET_PATTERN } from '../../core/time/index.js';
import { clean, escapeRegExp } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Topnic';
export const TOPNIC_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page takes any text; taken here as one number of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-02T05:40:00", or with a space, without seconds or with a fraction.
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/;
// The fields the page reads that name the shipment.
const NAMES = ['topnicTracking', 'orderId'];
// No wording of Topnic's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
/** Whether a row's details already name its status as a word of their own. */
const names = (details: string, status: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(status)}(?![\\p{L}\\p{N}])`, 'iu').test(details);

/** A Topnic number, upper case and without spaces. */
export function normalizeTopnicNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/**
 * A row's clock, as the page reads it with `new Date()`: an instant when it carries an offset or is a count of
 * milliseconds, else a wall clock, which the page shows as written.
 */
function clockOf(value: unknown): { time: string; at: number } | { local_time: string; at: number } {
  if (typeof value === 'number') {
    const time = epochMillisTime(value);
    if (time) return { time: time.iso, at: time.timestamp };
  }
  const raw = text(value, 40);
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const time = explicitOffsetTime(raw);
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

/** The service's reply for one number: the shipment's rows newest first. */
export function parseTopnicReply(body: string, raw: string): CarrierResult {
  const number = normalizeTopnicNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('success' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.success !== true) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (reply.trackingEvent === null) throw new NotFoundError(PROVIDER, `${PROVIDER} has no tracking data for this number`);
  const shipment = reply.trackingEvent;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  // A shipment that names itself must carry the number asked, under those names or another field.
  if (NAMES.some((key) => text(shipment[key], 64))
    && !Object.values(shipment).some((value) => squeeze(text(value, 64)) === number)) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const rows = shipment.trackingEventDetails ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const status = text(row.trackingStatus, 120);
    const details = text(row.deliveryDescription, 500);
    // The page shows the row's status above its details.
    const description = status && details && !names(details, status) ? `${status}: ${details}` : details || status;
    if (!description) continue;
    const { at, ...clock } = clockOf(row.deliveryDateTime);
    const key = JSON.stringify([clock, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ at, index: kept.length, event: { ...clock, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first, as the page lists them; rows of one minute keep the order the reply gives.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  // In English, "United Kingdom".
  const country = text(shipment.shippingToCountryName, 60);
  const iso = countryCode(country);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(iso ? { destination_country: iso } : country ? { destination_country_name: country } : {}),
    events,
  };
}
