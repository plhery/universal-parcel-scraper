/**
 * swftbox's tracker on t2.swftbox.com. For an id of eight or ten letters and digits, the page asks the GraphQL query
 * `OrderBySwftboxTracking` of `slifer.swftbox.com/graphql`, which answers without a login: the order's id
 * (`swftboxTracking`), its status, whether it is a return pickup (`isReverse`) or leaves the country
 * (`isInternational`, `isRemote`), its delivery window (`timing`) and its history (`statusHistory`: `date`, `status`,
 * `action`). The page draws the history rows whose status it titles, and the order's creation; it says the order was
 * delivered, cancelled or returned to the shop by the order's status. An id the service does not hold gets the error
 * code `ENTITY_NOT_FOUND`. The shop's reference and the partner carrier of an order sent abroad are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'swftbox';
export const SWFTBOX_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page looks an id up when it has eight or ten characters; a twelve-character one is a recipient's link.
const NUMBER = /^(?:[A-Z0-9]{8}|[A-Z0-9]{10})$/;
// "2026-03-04T10:20:30.000Z", with a space, without seconds, with a fraction or with an offset.
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,7})?)?(Z|[+-]\d{2}:?\d{2})?$/i;
// The error code of the service's answer for an id it does not hold.
const NOT_FOUND = 'ENTITY_NOT_FOUND';
// The history row the page titles as the order's creation: no status, and this action.
const CREATED = 'CREATE';

// The page's English titles for the history statuses it draws, with the stage each gives. Processing has no place
// before or after the pickup the page shows, so it gives none.
const CODES: ReadonlyMap<string, { label: string; stage?: Stage }> = new Map([
  [CREATED, { label: 'Order Created', stage: 'registered' }],
  ['PROCESSING', { label: 'Processing' }],
  ['PICKED_UP', { label: 'Picked Up', stage: 'accepted' }],
  ['DELIVERING', { label: 'Out for Delivery', stage: 'out_for_delivery' }],
  ['ATTEMPTED', { label: 'Attempted', stage: 'failed_attempt' }],
  ['DELIVERED', { label: 'Delivered', stage: 'delivered' }],
  ['CANCELLED', { label: 'Order Cancelled', stage: 'exception' }],
  ['RTN_REQUESTED', { label: 'Return Requested', stage: 'registered' }],
  ['RTN_PICKED_UP', { label: 'Picked Up', stage: 'accepted' }],
  ['RTN_TO_PARTNER', { label: 'Returning to Merchant', stage: 'in_transit' }],
  ['RTN_COMPLETED', { label: 'Returned to merchant', stage: 'returned' }],
]);

// The order statuses the page closes with a notice of its own, by their letters alone: it writes them as `delivered`
// or `rtoComplete`.
// It gives every step of a return to the shop one notice, "Order returned to merchant"; only the last, `rtoComplete`,
// has the parcel back, and the others take the words of the page's own step for a parcel on its way there.
const RETURNING = { label: 'Returning to Merchant', stage: 'exception' } as const;
const FINISHED: ReadonlyMap<string, { label: string; stage: Stage }> = new Map<string, { label: string; stage: Stage }>([
  ['delivered', { label: 'Order Delivered', stage: 'delivered' }],
  ['cancelled', { label: 'Order Cancelled', stage: 'exception' }],
  ['rto', RETURNING], ['rtoinitiated', RETURNING], ['rtoassigned', RETURNING], ['rtopickedup', RETURNING],
  ['rtocomplete', { label: 'Order returned to merchant', stage: 'returned' }],
]);

/** The stage of a history status code, or of the creation row's action. */
export function swftboxStage(code: string | null): Stage | undefined {
  return code === null ? undefined : CODES.get(code)?.stage;
}

const STATUS_MAP: CarrierStatusMap = { stage: (code) => swftboxStage(code), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A swftbox id, upper case and without spaces. */
export function normalizeSwftboxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} ids are 8 or 10 letters and digits`);
  return number;
}

/** A time of the service: an instant when it carries an offset, else the wall clock it writes. */
function clockOf(value: unknown): { time: string; at: number } | { local_time: string; at: number } | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const local = `${match[1]}T${match[2]}:${match[3] ?? '00'}`;
  const at = Date.parse(`${local}Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) return null;
  if (!match[4]) return { local_time: local, at };
  const time = explicitOffsetTime(`${local}${match[4].toUpperCase()}`);
  return time ? { time: time.iso, at: time.timestamp } : null;
}

/** The delivery window the page shows for an order still on its way to the recipient, when it is given in instants. */
function estimate(order: Record<string, unknown>): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  if (order.isReverse === true || order.isInternational === true || order.isRemote === true || !isRecord(order.timing)) return { expected_delivery: null };
  if (!text(order.timing.expectedDropDateEnd, 40)) return { expected_delivery: null };
  const [start, end] = [clockOf(order.timing.displayedEtaStart), clockOf(order.timing.displayedEtaEnd)];
  if (!end || !('time' in end)) return { expected_delivery: null };
  return { expected_delivery: end.time, ...(start && 'time' in start && start.at < end.at ? { expected_delivery_from: start.time } : {}) };
}

/** The service's answer for one id: the rows the page draws, newest first. */
export function parseSwftboxReply(body: string, raw: string): CarrierResult {
  const number = normalizeSwftboxNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('data' in reply || 'errors' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const order = isRecord(reply.data) ? reply.data.OrderBySwftboxTracking : undefined;
  if (Array.isArray(reply.errors) && reply.errors.length) {
    const missing = !isRecord(order) && reply.errors.every((error) => isRecord(error) && isRecord(error.extensions)
      && error.extensions.code === NOT_FOUND && (!Array.isArray(error.path) || error.path[0] === 'OrderBySwftboxTracking'));
    if (missing) throw new NotFoundError(PROVIDER, `${PROVIDER} has no order under this id`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (!isRecord(order)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page opens the order the id names; one that names another id is not the one asked.
  const named = squeeze(text(order.swftboxTracking, 64));
  if (named && named !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another id`);
  const rows = order.statusHistory ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  let created = false;
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  // Oldest first, as the page sorts them before it keeps the first creation row.
  const dated = (rows as unknown[]).map((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const status = text(row.status, 80);
    const code = status || (text(row.action, 80) === CREATED ? CREATED : '');
    const known = CODES.get(code);
    // The page draws no other row.
    if (!known) return null;
    const clock = clockOf(row.date);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    return { code, known, clock, index };
  }).filter((row) => row !== null).sort((a, b) => a.clock.at - b.clock.at || a.index - b.index);
  for (const { code, known, clock: { at, ...clock } } of dated) {
    if (code === CREATED && created) continue;
    created ||= code === CREATED;
    const key = JSON.stringify([clock, known.label]);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ at, index: kept.length, event: { ...clock, description: known.label, provider_code: code,
      ...(known.stage ? { stage: known.stage, stage_source: 'carrier_map' } : {}) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; of two rows at one time, the one the reply lists later.
  kept.sort((a, b) => b.at - a.at || b.index - a.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  // The page closes a delivered, cancelled or returned order with its own notice, whatever its rows say.
  const finished = FINISHED.get(text(order.status, 40).toLowerCase().replace(/_/g, ''));
  const stage = finished?.stage ?? lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    ...(finished === RETURNING ? { return_state: 'under_way' as const } : {}),
    last_status_text: finished?.label ?? latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(finished ? { expected_delivery: null } : estimate(order)),
    events,
  };
}
