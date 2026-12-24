/**
 * AbujaErrands' tracker, `GET /api/v1/tracking/{number}`, the lookup its home page's form makes. A shipment it holds
 * comes back as `data`: the number, its `delivery_status` code, the pickup and delivery towns, the delivery estimate
 * or the time it was delivered, and `status_timeline`, each status it moved to with the time it changed. A number it
 * does not hold gets HTTP 404 and `{"message":"Tracking number not found."}`.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { abujaErrandsStage } from './status.js';

export const PROVIDER = 'AbujaErrands';
export const ABUJA_ERRANDS_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;
const NOT_FOUND = 'Tracking number not found.';
const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const CODE = /^[a-z][a-z_ ]{1,40}$/i;

/**
 * A number as the tracker reads it, AE-NG- and eight letters or digits, as the page's example shows. The library
 * hands numbers over without their hyphens, so they are put back.
 */
export function normalizeAbujaErrandsNumber(raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]+/g, '').toUpperCase() : '';
  const match = /^AENG([A-Z0-9]{8})$/.exec(compact);
  if (!match) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are AE-NG- and eight letters or digits`);
  return `AE-NG-${match[1]}`;
}

/** The status as the page labels it: `out_for_delivery` reads Out For Delivery. */
function label(code: string): string {
  return code.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** A time with its offset as an instant; one without, as the wall clock it is. */
function clock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const instant = explicitOffsetTime(value);
  if (instant) return { time: instant.iso };
  const match = typeof value === 'string' ? WALL_CLOCK.exec(value.trim()) : null;
  if (!match || !calendarDay(Number(match[1]), Number(match[2]), Number(match[3]))) return null;
  return { local_time: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` };
}

function code(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !CODE.test(value.trim())) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  return value.trim().toLowerCase().replace(/\s+/g, '_');
}

function scan(row: unknown): CarrierEvent | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status change`);
  const status = code(row.to_status ?? row.status);
  if (!status) return null;
  const when = clock(row.changed_at);
  if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  const stage = abujaErrandsStage(status);
  // The remarks a dispatcher writes beside a change are free text and are left out.
  return { ...when, description: label(status), provider_code: status, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

const order = (event: CarrierEvent): number => Date.parse(event.time ?? `${event.local_time}Z`);

/** The not-found answer: the tracker's own message, alone. */
export function isAbujaErrandsNotFound(body: unknown): boolean {
  return isRecord(body) && body.message === NOT_FOUND && Object.keys(body).length === 1;
}

/** The shipment the tracker returned for the number asked, its status changes newest first. */
export function parseAbujaErrandsReply(body: unknown, raw: string): CarrierResult {
  const number = normalizeAbujaErrandsNumber(raw);
  if (isAbujaErrandsNotFound(body)) throw new NotFoundError(PROVIDER);
  if (!isRecord(body)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!isRecord(body.data)) {
    if (typeof body.message === 'string') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not read the number`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned no shipment`);
  }
  const data = body.data;
  const echoed = typeof data.tracking_number === 'string' && data.tracking_number.length <= 40
    ? data.tracking_number.replace(/[\s-]+/g, '').toUpperCase() : '';
  if (echoed !== number.replace(/-/g, '')) throw new SchemaError(PROVIDER, `${PROVIDER} answered for another number`);
  const timeline = data.status_timeline ?? [];
  if (!Array.isArray(timeline) || timeline.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid timeline`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of timeline) {
    const event = scan(row);
    if (!event) continue;
    const key = JSON.stringify([event.time ?? event.local_time, event.provider_code]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  // Newest first; the reply's own order breaks ties.
  events.reverse().sort((a, b) => order(b) - order(a));

  const current = code(data.delivery_status) ?? events[0]?.provider_code ?? null;
  if (!current) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the shipment without a status`, { reason: 'listed' });
  const stage: Stage | undefined = abujaErrandsStage(current);
  const delivered = stage === 'delivered' ? clock(data.actual_delivery_at)?.time ?? null : null;
  const estimate = stage === 'delivered' ? null : clock(data.estimated_delivery_at);
  const latest = events[0];
  // The town and the state, all the reply says of where the parcel goes.
  const destination = isRecord(data.delivery_destination) ? data.delivery_destination : {};
  const town = [destination.city, destination.state].map((part) => typeof part === 'string' ? clean(part, 80) : '')
    .filter((part, index, parts) => part && parts.indexOf(part) === index).join(', ');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: current,
    last_status_text: label(current),
    last_update: latest?.time ?? null,
    ...(latest?.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: estimate?.time ?? estimate?.local_time ?? null,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(town ? { receiver_address: town } : {}),
    events,
  };
}
