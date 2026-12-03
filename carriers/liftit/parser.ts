/**
 * Liftit's tracker. The tracking page at tracking.liftit.co asks `api.liftit.co/v1/show_task?uuid=<code>`
 * for a task code (T…) and `api.liftit.co/v1/show_order/<code>` for an order code (O…). A found reply is
 * `status` "ok" and the task in `data`: its code (`uuid`), a status code (`status`), the times of its
 * steps (`warehouse`, `service.driver_assignment_time`, `going_time`, `arrive_time`, `delivered_time`,
 * `unload_time`, `updated_at`), the estimate (`eta_time`), and the driver, vehicle, recipient's signature,
 * delivery photos, drop-off point and shop. An order without a task yet has `order.has_task` false.
 * An unknown task code gets HTTP 200 and `status` "zero_results"; an unknown order code HTTP 422 and
 * error code 2034, "Order(s) not found".
 *
 * The page reads a time without an offset as UTC.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { liftitCodeStage, liftitSentence, liftitStepStage, statusMap, STEP } from './status.js';

export const PROVIDER = 'Liftit';
export const LIFTIT_MAX_BYTES = 512 * 1024;
// Task and order codes are a T or O, hexadecimal digits and an L; the page sends any other code as a task's.
// 4 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,40}$/;
// An ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The error code of an unknown order.
const ORDER_NOT_FOUND = 2034;
// Status codes after which the task has ended: delivered, cancelled, returned.
const ENDED: ReadonlySet<number> = new Set([4, 5, 6, 101]);
const RETURNED: ReadonlySet<number> = new Set([6, 101]);

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Liftit task or order code, upper case and without spaces. */
export function normalizeLiftitNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are 4 to 40 letters and digits`);
  return number;
}

/** Whether a code is an order's, which the page asks the order route for. */
export const isLiftitOrder = (number: string): boolean => number.startsWith('O');

/** A step's instant: the page reads a time without an offset as UTC. Null when the task has no such time. */
function readTime(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  }
  const fraction = match[7] ? match[7].slice(0, 4) : '';
  const offset = !match[8] || match[8] === 'Z' ? 'Z' : match[8].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}${fraction}${offset}`).toISOString();
}

/**
 * The reply for one code: the task's steps as events, newest first, and the parcel's stage from the
 * task's status code. `httpStatus` is the reply's HTTP status, 200 or 422.
 */
export function parseLiftitReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  const number = normalizeLiftitNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (httpStatus === 422) {
    if (isRecord(reply.errors) && reply.errors.code === ORDER_NOT_FOUND) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  if (reply.status === 'zero_results') throw new NotFoundError(PROVIDER);
  if (reply.status !== 'ok') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const task = reply.data;
  if (!isRecord(task)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid task`);

  // A task code comes back as the task's own; an order's reply names the task, and the order when it says.
  const order = isRecord(task.order) ? task.order : null;
  const echoed = isLiftitOrder(number) ? order?.uuid : task.uuid;
  if (typeof echoed === 'string' && echoed.trim().toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another code`);
  }
  if (order && order.has_task === false) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  if (typeof task.status !== 'number' || !Number.isInteger(task.status)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  if (task.service !== undefined && task.service !== null && !isRecord(task.service)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid service`);
  }
  const status = task.status;
  const service = isRecord(task.service) ? task.service : {};
  const times = {
    warehouse: readTime(task.warehouse), assigned: readTime(service.driver_assignment_time), going: readTime(task.going_time),
    arrived: readTime(task.arrive_time), delivered: readTime(task.delivered_time), unloaded: readTime(task.unload_time),
    updated: readTime(task.updated_at), eta: readTime(task.eta_time),
  };

  // The page's steps, each at its time: a delivery only for a delivered task, a return at the time the task
  // ended, and a rescheduling at the task's last update.
  const steps: Array<[string, string | null]> = [
    [STEP.warehouse, times.warehouse], [STEP.assigned, times.assigned], [STEP.going, times.going], [STEP.arrived, times.arrived],
    ...(status === 4 ? [[STEP.delivered, times.delivered]] as Array<[string, string | null]> : []),
    ...(RETURNED.has(status) ? [[STEP.returned, times.delivered ?? times.unloaded ?? times.arrived ?? times.going]] as Array<[string, string | null]> : []),
    ...(status === 102 ? [[STEP.rescheduled, times.updated]] as Array<[string, string | null]> : []),
  ];
  const events: CarrierEvent[] = steps
    .filter((step): step is [string, string] => step[1] !== null)
    .map(([description, time]) => ({ time, description, stage: liftitStepStage(description)!, stage_source: 'carrier_map' }));
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; steps at the same time keep the page's order, the later step first.
  events.reverse().sort((a, b) => (a.time! < b.time! ? 1 : a.time! > b.time! ? -1 : 0));
  const latest = events[0]!;
  const code = String(status);
  const coded = liftitCodeStage(code);
  const lead = leadingScan(events, statusMap);
  const stage = coded ?? (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: code,
    last_status_text: liftitSentence(code) ?? latest.description!,
    last_update: latest.time!,
    expected_delivery: !ENDED.has(status) ? times.eta : null,
    ...(status === 4 && times.delivered ? { delivered_at: times.delivered } : {}),
    events,
  };
}
