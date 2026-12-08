/**
 * LTL's tracker. Its order page asks `ltl-api/interfaces/api/searchInvoiceInfo` for a waybill with
 * an access id and key the page gives every visitor. The reply's `status` is "100" when the lookup
 * ran; the page shows `data.err_msg` for any other. `data.list` holds the waybill's rows, newest
 * first, each with Korean wording in `status`, a status code in `status_text` and a wall clock in
 * `time`. The page draws nothing for an empty list, which is also LTL's answer for a waybill it does
 * not hold.
 *
 * The reader keeps each row's wording, code and time. It drops a row's `detail` and `fileUrl`, which
 * may describe or picture the delivery.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { ltlKrStage, statusMap } from './status.js';

export const PROVIDER = 'LTL KR';
export const LTL_KR_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
// The page searches only waybills that start with L and run to eight to sixteen characters.
const NUMBER = /^L(?=[A-Z]*\d)[A-Z0-9]{7,15}$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
const CODE = /^[a-z_]{1,40}$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An LTL waybill, trimmed and upper-cased. */
export function normalizeLtlKrNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.trim().toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are L and 7 to 15 letters and digits`);
  return number;
}

/** A row's wall clock, and its order among the rows. */
function readClock(value: unknown): { local_time: string; order: number } | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const local = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  const order = Date.parse(`${local}Z`);
  // Date.parse rolls 30 February over; the round trip refuses it.
  return Number.isNaN(order) || new Date(order).toISOString().slice(0, 19) !== local ? null : { local_time: local, order };
}

/** The waybill's rows, newest first, staged by their codes. */
export function parseLtlKrReply(body: string, raw: string): CarrierResult {
  normalizeLtlKrNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.status !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page shows any other status as an error, with the reply's message.
  if (reply.status !== '100') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the waybill up`);
  const data = reply.data;
  if (!isRecord(data) || !Array.isArray(data.list) || data.list.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a waybill without its rows`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of data.list) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.status, 500);
    if (!description) continue;
    const clock = readClock(row.time);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const code = text(row.status_text, 40);
    const providerCode = CODE.test(code) ? code : '';
    const key = JSON.stringify([clock.local_time, description, providerCode]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = ltlKrStage(providerCode, description);
    const event: CarrierEvent = { local_time: clock.local_time, description,
      ...(providerCode ? { provider_code: providerCode } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }
  // LTL answers a waybill it does not hold with an empty list, as it does one it has not scanned yet.
  if (!events.length) throw new NotFoundError(PROVIDER);

  // The page draws the reply's order, newest first; for one time, keep it.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => order.get(b)! - order.get(a)! || position.get(a)! - position.get(b)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
