/**
 * Ontask Express's tracker. The tracking page at logistics.ontaskksad2d.com posts `{ orderCodes: [numbers] }` to
 * `/api1/logistic_sys/comm_order_tracking` on the same host and reads `data`, an order per number asked: its
 * `orderCode`, `isExist`, and `trackList`, its scans newest first, each a time (`timeDot`), an English wording
 * (`processEn`) and a Chinese one (`processZh`). An order the service does not hold has `isExist` false, which the
 * page shows as "Order not found"; one it holds without scans shows as "No Info". An order also lists its
 * dispatches (`sendList`), which the page shows inside it only beside its own scans, and a voyage number; scans
 * carry proof images (`outProofUrl`). None of those is read. The service writes an upper-case letter O of the
 * number it echoes as a zero.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { ontaskStage, statusMap } from './status.js';

export const PROVIDER = 'ontask-express';
export const ONTASK_MAX_BYTES = 512 * 1024;
const MAX_ORDERS = 5;
const MAX_SCANS = 300;
// The page sends each word of its field as a number; no public page shows one, so any short code is taken.
const NUMBER = /^[A-Z0-9][A-Z0-9_-]{3,39}$/;
// An ISO time, or "2026-03-10 08:05:31", with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

/** An Ontask Express number as the adapter sends it: upper case, without spaces. */
export function normalizeOntaskNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Ontask Express numbers are 4 to 40 letters and digits');
  return number;
}

/** A number as the service echoes it: upper case, its letter O a zero. */
const echoed = (value: unknown) => (typeof value === 'string' ? value.normalize('NFKC').toUpperCase().replace(/\s+/gu, '').replaceAll('O', '0') : '');

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A time as the page's `new Date()` reads it: an instant for milliseconds or a stated offset, else a wall clock. */
function clockOf(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > Date.UTC(2001, 0, 1)) return { time: new Date(value).toISOString() };
  const parts = CLOCK.exec(text(value, 40));
  const date = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !date) return invalid('Ontask Express returned an invalid time');
  const wall = `${date}T${parts[4]}:${parts[5]}:${parts[6] ?? '00'}`;
  if (!parts[7]) return { local_time: wall };
  const offset = parts[7] === 'Z' ? 'Z' : parts[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;

/** The order for one number, its scans newest first. */
export function parseOntaskReply(body: string, raw: string): CarrierResult {
  const number = normalizeOntaskNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'Ontask Express returned a reply that is not JSON', { cause: error });
  }
  if (!isRecord(reply)) return invalid('Ontask Express returned an invalid reply');
  // The page shows any other code as a failed search, with the reply's message.
  if (reply.code !== 200) throw new IndeterminateError(PROVIDER, 'Ontask Express could not look the number up');
  if (!Array.isArray(reply.data) || reply.data.length > MAX_ORDERS) return invalid('Ontask Express returned an invalid list of orders');
  // Each number asked gets an order, held or not: one missing is no answer about it.
  const order: unknown = (reply.data as unknown[]).find((item) => isRecord(item) && echoed(item.orderCode) === echoed(number));
  if (order === undefined) throw new IndeterminateError(PROVIDER, 'Ontask Express answered for another number');
  if (!isRecord(order) || typeof order.isExist !== 'boolean') return invalid('Ontask Express returned an invalid order');
  if (!order.isExist) throw new NotFoundError(PROVIDER);

  const scans = order.trackList ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_SCANS) return invalid('Ontask Express returned an invalid list of scans');
  const events = (scans as unknown[]).map((scan): CarrierEvent => {
    if (!isRecord(scan)) return invalid('Ontask Express returned an invalid scan');
    const description = text(scan.processEn, 500) || text(scan.processZh, 500);
    if (!description) return invalid('Ontask Express returned a scan without wording');
    const staged = ontaskStage(description);
    return { ...clockOf(scan.timeDot), description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  });
  if (events.length === 0) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's order, newest first too, breaks ties.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((a, b) => (sortKey(a.event) < sortKey(b.event) ? 1 : sortKey(a.event) > sortKey(b.event) ? -1 : a.index - b.index))
    .map(({ event }) => event);
  const latest = ordered[0]!;
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events: ordered,
  };
}
