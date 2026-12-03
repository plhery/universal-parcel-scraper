/**
 * ICS Couriers' tracker, a white-label of PSP-Express's. The tracking page asks
 * `my.psp-express.com/api/ics-couriers/shipment/{number}`, which answers JSON with `status` true and the
 * shipment's statuses (`statuses`: `created_at`, `description`, `country` and the `subdivision`'s `name`).
 * A number it does not hold gets HTTP 404 with `status` false and the message "Відправлення не знайдено !",
 * "shipment not found".
 *
 * The page reads a status's time with the browser's date parser, so a time with an offset is an instant
 * and one without it a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'ICS Couriers';
export const ICS_COURIERS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// ICS publishes no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The tracker's message for a number it does not hold.
const NOT_FOUND = /не\s+знайдено|не\s+найдено|not\s+found/i;

/** The statuses are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An ICS number, upper case and without spaces. */
export function normalizeIcsCouriersNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A status's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** The place the page shows: the country and the PSP-Express subdivision. */
function place(scan: Record<string, unknown>): string {
  const subdivision = isRecord(scan.subdivision) ? text(scan.subdivision.name, 120) : '';
  return [text(scan.country, 80), subdivision].filter(Boolean).join(', ');
}

/** The reply of HTTP 200 or 404: the statuses newest first, staged by their wording. */
export function parseIcsCouriersReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  normalizeIcsCouriersNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status !== true) {
    if (reply.status === false && NOT_FOUND.test(text(reply.message, 200))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  if (httpStatus !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered a shipment with HTTP ${httpStatus}`);
  const scans = reply.statuses ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of statuses`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
    const description = text(scan.description, 300);
    if (!description) continue;
    const when = readClock(scan.created_at);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
    const location = place(scan);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
