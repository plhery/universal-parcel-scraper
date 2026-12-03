/**
 * Tinikaa's tracking page is a React Router route, `/track/{reference}`, whose loader answers with the reference
 * typed in and an `outcome`: `found` with the delivery, `not-found`, or `busy` when the connection made too many
 * lookups. The route's `.data` address returns that loader data as a turbo-stream. A delivery carries its status
 * code and label, the city, when it was booked and last updated, and `steps`, each status it reached with its label
 * and instant, oldest first. Names, telephones and addresses are never part of it.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { tinikaaStage } from './status.js';

export const PROVIDER = 'Tinikaa';
export const TINIKAA_MAX_BYTES = 512 * 1024;
export const ROUTE = 'routes/track';
const MAX_EVENTS = 200;
const MAX_DEPTH = 64;
const CODE = /^[A-Za-z]{2,40}$/;
// The page's own labels for statuses whose server label it replaces.
const LABELS: Readonly<Record<string, string>> = {
  Draft: 'Request received', Quoted: 'Fare quoted', AwaitingPayment: 'Booking confirmed', Paid: 'Payment arranged', InTransit: 'On the way',
};
// Turbo-stream's stand-ins for values JSON lacks.
const SPECIAL = new Map<number, unknown>([[-1, undefined], [-2, Number.NaN], [-3, -Infinity], [-4, -0], [-5, null],
  [-6, Infinity], [-7, undefined]]);

/**
 * A Pick & Drop reference, TIN-PD- and eight letters or digits without O, I, L, 0 or 1, as the page's script checks
 * it. The library hands numbers over without hyphens, so they are put back.
 */
export function normalizeTinikaaNumber(raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]+/g, '').toUpperCase() : '';
  const match = /^TINPD([2-9A-HJKMNP-Z]{8})$/.exec(compact);
  if (!match) throw new InvalidInputError(PROVIDER, `${PROVIDER} references are TIN-PD- and eight letters or digits`);
  return `TIN-PD-${match[1]}`;
}

const invalid = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid tracking page stream`);

/**
 * The first line of a turbo-stream, decoded: objects and arrays hold the indexes of their members, negative indexes
 * stand for values JSON lacks and a typed value is an array headed by its type's name. A date becomes its ISO
 * instant; other typed values, a thrown response or a redirect, keep only their type.
 */
export function decodeTurboStream(stream: string): unknown {
  let values: unknown;
  try { values = JSON.parse(stream.split('\n', 1)[0]!); } catch { throw invalid(); }
  if (!Array.isArray(values) || !values.length) throw invalid();
  const table: readonly unknown[] = values;
  const done = new Map<number, unknown>();
  const open = new Set<number>();
  const read = (index: unknown, depth: number): unknown => {
    if (typeof index !== 'number' || !Number.isInteger(index) || index >= table.length) throw invalid();
    if (index < 0) {
      if (!SPECIAL.has(index)) throw invalid();
      return SPECIAL.get(index);
    }
    if (done.has(index)) return done.get(index);
    if (open.has(index) || depth > MAX_DEPTH) throw invalid();
    const value = table[index];
    if (value === null || typeof value !== 'object') {
      done.set(index, value);
      return value;
    }
    open.add(index);
    let decoded: unknown;
    if (Array.isArray(value) && typeof value[0] === 'string') {
      const instant = value[0] === 'D' && typeof value[1] === 'number' ? new Date(value[1]) : null;
      decoded = instant && Number.isFinite(instant.getTime()) ? instant.toISOString() : { $type: value[0] };
    } else if (Array.isArray(value)) {
      decoded = value.map((member) => read(member, depth + 1));
    } else {
      decoded = Object.fromEntries(Object.entries(value).map(([key, member]) => {
        const name = /^_\d{1,9}$/.test(key) ? table[Number(key.slice(1))] : undefined;
        if (typeof name !== 'string') throw invalid();
        return [name, read(member, depth + 1)];
      }));
    }
    open.delete(index);
    done.set(index, decoded);
    return decoded;
  };
  return read(0, 0);
}

function code(value: unknown): string {
  if (typeof value !== 'string' || !CODE.test(value)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  return value;
}

/** The words the page shows for a status: its own for the booking steps and the trip, otherwise the server's. */
function label(status: string, given: unknown): string {
  const text = typeof given === 'string' ? given.trim().replace(/\s+/g, ' ').slice(0, 200) : '';
  return LABELS[status] ?? (text || status);
}

function step(row: unknown): CarrierEvent {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
  const status = code(row.status);
  const at = explicitOffsetTime(row.at);
  if (!at) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  const stage = tinikaaStage(status);
  // The note beside a step is free text and is left out.
  return { time: at.iso, description: label(status, row.label), provider_code: status, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

/** The tracking route's loader data, out of the stream's route map. */
function routeData(decoded: unknown): Record<string, unknown> {
  const route = isRecord(decoded) ? decoded[ROUTE] : undefined;
  if (isRecord(route) && isRecord(route.data)) return route.data;
  throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking data`);
}

/** The delivery the page shows for the reference asked, its steps newest first. */
export function parseTinikaaStream(stream: string, raw: string): CarrierResult {
  const reference = normalizeTinikaaNumber(raw);
  const data = routeData(decodeTurboStream(stream));
  if (typeof data.reference !== 'string' || data.reference.toUpperCase() !== reference) {
    throw new SchemaError(PROVIDER, `${PROVIDER} answered for another reference`);
  }
  const outcome = isRecord(data.outcome) ? data.outcome : null;
  if (outcome?.state === 'not-found') throw new NotFoundError(PROVIDER);
  if (outcome?.state === 'busy') throw new RateLimitedError(PROVIDER);
  if (outcome?.state !== 'found' || !isRecord(outcome.tracking)) {
    if (!outcome) throw new IndeterminateError(PROVIDER, `${PROVIDER} returned the page without an outcome`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an outcome it does not describe`);
  }
  const tracking = outcome.tracking;
  if (typeof tracking.reference !== 'string' || tracking.reference.toUpperCase() !== reference) {
    throw new SchemaError(PROVIDER, `${PROVIDER} answered for another reference`);
  }
  // A shop order travelling in several parcels lists them; a Pick & Drop delivery is one.
  if (Array.isArray(tracking.parcels) && tracking.parcels.length) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an order of several parcels for a Pick & Drop reference`);
  }
  const steps = tracking.steps ?? [];
  if (!Array.isArray(steps) || steps.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid timeline`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of steps) {
    const event = step(row);
    const key = `${event.time} ${event.provider_code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  // Newest first; the page's own order, oldest first, breaks ties.
  events.reverse().sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const current = code(tracking.status);
  const stage: Stage | undefined = tinikaaStage(current);
  const updated = explicitOffsetTime(tracking.updatedAt);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: current,
    last_status_text: label(current, tracking.statusLabel),
    last_update: events[0]?.time ?? updated?.iso ?? null,
    events,
  };
}
