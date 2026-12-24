/**
 * Redbox's tracker. Its page asks `postie.redbox.mv/api/public/tracking?tracking_number=<number>` without a
 * session and draws the reply: the parcel's number, how it travels (`medium`), its type, the sender and consignee
 * with their places, and its log (`tracking_logs`: an icon, a `timestamp`, a `description`, a `location` and
 * public remarks). A number it does not hold gets HTTP 404.
 *
 * The reader keeps the number, the medium and the log's dated wording and places. It drops the sender, the
 * consignee, their places and the remarks, which can name people.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Redbox';
export const REDBOX_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
// The page sends whatever is typed and gives no layout.
const NUMBER = /^(?=[A-Za-z-]*\d)[A-Za-z0-9-]{4,40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
// Milliseconds since 1970 between 2000 and 2100, as the page's date library reads a number.
const EPOCH_MS = [946_684_800_000, 4_102_444_800_000] as const;

/** Redbox's log carries wording without codes; its icons are numbered pictures. The shared rules stage it. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Redbox tracking number, without surrounding spaces. */
export function normalizeRedboxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.trim() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and dashes`);
  return number;
}

/** A log entry's time: an instant that keeps its offset, or a wall clock when it states none. */
function readClock(value: unknown): { when: Pick<CarrierEvent, 'time' | 'local_time'>; order: number } | null {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < EPOCH_MS[0] || value > EPOCH_MS[1]) return null;
    return { when: { time: new Date(value).toISOString().replace('.000Z', 'Z') }, order: value };
  }
  const raw = text(value, 40);
  const match = ISO.exec(raw);
  if (!match) return null;
  if (match[1]) {
    const instant = explicitOffsetTime(raw.replace(' ', 'T'));
    return instant ? { when: { time: instant.iso }, order: instant.timestamp } : null;
  }
  const wall = raw.replace(' ', 'T').replace(/\.\d+$/, '');
  const local = wall.length === 16 ? `${wall}:00` : wall;
  const order = Date.parse(`${local}Z`);
  return Number.isNaN(order) ? null : { when: { local_time: local }, order };
}

/** The parcel's log, newest first, staged by its wording. */
export function parseRedboxReply(body: string, raw: string): CarrierResult {
  const number = normalizeRedboxNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  const logs = reply.tracking_logs ?? [];
  if (!Array.isArray(logs) || logs.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned a parcel without a log`);
  if (!Object.hasOwn(reply, 'tracking_number')) throw new SchemaError(PROVIDER, `${PROVIDER} returned a parcel without its number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const entry of logs) {
    if (!isRecord(entry)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid log entry`);
    const description = text(entry.description, 500);
    if (!description) continue;
    const clock = readClock(entry.timestamp);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid log time`);
    const location = text(entry.location, 160);
    const key = JSON.stringify([clock.when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    const event: CarrierEvent = { ...clock.when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }

  const [sender, recipient, address] = [text(reply.sender, 160), text(reply.consignee, 160), text(reply.destination, 200)];
  const parcel = normalizeTrackingNumber(text(reply.tracking_number, 64));
  const medium = text(reply.medium, 80);
  const extra: Partial<CarrierResult> = {
    ...(parcel && parcel !== normalizeTrackingNumber(number) ? { canonical_tracking_number: parcel } : {}),
    ...(medium ? { service_name: medium } : {}),
    ...(sender ? { sender_name: sender } : {}), ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
  };
  // The parcel is booked, but nothing has been logged yet.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; for one time, the later entry in the reply first.
  events.reverse();
  events.sort((a, b) => order.get(b)! - order.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording:language' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    expected_delivery: null,
    ...extra,
    events,
  };
}
