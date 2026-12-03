/**
 * ShipWays' tracker. Its page asks `app.shipways.in/api/tracking/<number>`, without a session, for a tracking
 * number or an order ID, and draws the reply: the shipment's number (`trackingNumber`), service, current status
 * text and stage, two flags (on hold, an exception that ends the shipment) and its scans, oldest first (`status`,
 * `stageLabel`, `location`, `date`, `dateSource`). A number it does not hold gets HTTP 404.
 *
 * A scan whose `dateSource` is `RECEIVED` is dated when ShipWays received the update rather than when it was
 * scanned; the page says so beside it, and the reader keeps that date as the scan's time.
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

export const PROVIDER = 'ShipWays';
export const SHIPWAYS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
// Tracking numbers and order IDs: the page allows 100 characters and gives no layout.
const NUMBER = /^(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{4,60}$/;
const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

/** ShipWays' scans carry wording and a stage label without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A ShipWays tracking number or order ID, without surrounding spaces. */
export function normalizeShipwaysNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 100 ? raw.trim() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 60 letters, digits, dashes and underscores`);
  return number;
}

/** A scan's date: an instant that keeps its offset, or a wall clock when it states none. */
function readClock(value: unknown): { when: Pick<CarrierEvent, 'time' | 'local_time'>; order: number } | null {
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

/** The shipment's scans, newest first, staged by their wording or stage label. */
export function parseShipwaysReply(body: string, raw: string): CarrierResult {
  const number = normalizeShipwaysNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !Array.isArray(reply.events) || reply.events.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without a list of scans`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const scan of reply.events) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const label = text(scan.stageLabel, 120);
    const description = text(scan.status, 500) || label;
    if (!description) continue;
    const clock = readClock(scan.date);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = text(scan.location, 160);
    const key = JSON.stringify([clock.when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    // The scan's own wording first, then the label ShipWays gave its stage.
    const worded = [description, label].map((wording) => classifyWording(wording, 'in_transit')).find((result) => result.source !== 'none');
    const event: CarrierEvent = { ...clock.when, description, ...(location ? { location } : {}),
      ...(worded ? { stage: worded.stage, stage_source: worded.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }

  const shipment = normalizeTrackingNumber(text(reply.trackingNumber, 64));
  const service = text(reply.serviceName, 120);
  const extra: Partial<CarrierResult> = {
    ...(shipment && shipment !== normalizeTrackingNumber(number) ? { canonical_tracking_number: shipment } : {}),
    ...(service ? { service_name: service } : {}),
  };
  // The shipment is booked, but no scan has come in yet.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order, oldest first, breaks ties.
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

