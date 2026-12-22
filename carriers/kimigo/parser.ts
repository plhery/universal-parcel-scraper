/**
 * MyPoint's guest tracker (mypoint.kz/tracking), the pickup network that hands out Kimigo's parcels in Kazakhstan.
 * Its page reads `GET /api/v1/tracking/{number}`: the order's `stage`, the `steps` it went through, each with a
 * code and, once MyPoint knows it, an `at` with its offset, the pickup `point` and the last day it keeps the parcel.
 */
import { InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay } from '../../core/result/pickup.js';
import { languageStageStatus } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { kimigoStep } from './status.js';

export const PROVIDER = 'Kimigo';
export const KIMIGO_MAX_BYTES = 64 * 1024;
const MAX_STEPS = 50;
// The page also takes the order numbers of the shops MyPoint serves, whose layouts it does not give.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;

/** A Kimigo number without its spaces, upper-cased as the page sends it. */
export function normalizeKimigoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Kimigo numbers are 6 to 40 letters, digits and dashes');
  return number;
}

function json(body: string): Record<string, unknown> {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, 'MyPoint returned a reply that is not JSON');
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, 'MyPoint returned an invalid reply');
  return reply;
}

/** The API's own answer for a number it does not hold, which it sends with HTTP 404. */
export function isKimigoNotFound(body: string): boolean {
  try {
    return json(body).code === 'ENTITY_NOT_FOUND';
  } catch {
    return false;
  }
}

const text = (value: unknown) => (typeof value === 'string' ? clean(value, 300) : '');

/** The order's dated steps, newest first, and the stage it is in. */
export function parseKimigoReply(body: string): CarrierResult {
  const reply = json(body);
  if (reply.code === 'ENTITY_NOT_FOUND') throw new NotFoundError(PROVIDER);
  const code = typeof reply.stage === 'string' ? reply.stage : '';
  const current = kimigoStep(code);
  if (!current) throw new SchemaError(PROVIDER, 'MyPoint returned an order in a stage its page does not draw');
  if (!Array.isArray(reply.steps) || reply.steps.length > MAX_STEPS) throw new SchemaError(PROVIDER, 'MyPoint returned an order without its steps');

  const dated: { event: CarrierEvent; at: number; index: number }[] = [];
  reply.steps.forEach((step, index) => {
    const known = isRecord(step) && typeof step.stage === 'string' ? kimigoStep(step.stage) : undefined;
    if (!isRecord(step) || !known) throw new SchemaError(PROVIDER, 'MyPoint returned an invalid step');
    // A step without a time was passed or reached, and MyPoint does not know when.
    if (step.at === undefined || step.at === null) return;
    const at = explicitOffsetTime(step.at);
    if (!at) throw new SchemaError(PROVIDER, 'MyPoint returned an invalid step time');
    dated.push({ index, at: at.timestamp, event: { time: at.iso, description: known.wording, stage: known.stage, stage_source: 'carrier_map',
      provider_code: step.stage as string } });
  });
  // MyPoint says "on the way" of any GR code, whether it exists or not: without one date it knows nothing of the parcel.
  if (!dated.length) throw new NoHistoryError(PROVIDER);

  const events = dated.sort((left, right) => right.at - left.at || right.index - left.index).map(({ event }) => event);
  const reached = events.find((event) => event.provider_code === code);
  const { stage } = current;
  const point = isRecord(reply.point) && ['ready_for_pickup', 'delivered'].includes(stage)
    ? [...new Set([text(reply.point.name), text(reply.point.address)])].filter(Boolean).join('\n') : '';
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: 'carrier_map',
    last_status_text: current.wording,
    ...(reached ? {} : { provider_code: code }),
    last_update: events[0]!.time!,
    ...(stage === 'delivered' && reached ? { delivered_at: reached.time! } : {}),
    expected_delivery: null,
    ...(point ? { pickup_point: point } : {}),
    ...collectByDay(stage, reply.keepUntil),
    events,
  };
}
