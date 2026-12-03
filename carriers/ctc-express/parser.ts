/**
 * CTC Express's tracker. Its page at a.ctc-expresstms2.com.tw asks `m.ctc-expresstms2.com.tw/api/v1/public/rucaptcha`
 * for a picture code and its session, then posts `{data: {barcode, _rucaptcha, session_id}}` to
 * `/public/shipment_logs`. A solved code gets a list of the consignment's rows, newest first as the page draws them:
 * a status code, its time (`created_at`) and the station. A number the tracker does not hold gets an empty list; a
 * code the server refuses gets HTTP 422.
 *
 * The page leaves driver assignments and an abnormal closing out of the history, so the reader does too.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { ctcLabel, ctcMappedStage, HIDDEN_CODES, statusMap } from './status.js';

export const PROVIDER = 'CTC Express';
export const CTC_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;
// Consignment, query and hand-written note numbers: the page gives no layout, so 6 to 30 letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CODE = /^[a-z][a-z_]{1,48}$/;
// An ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A CTC number, upper case and without spaces or dashes. */
export function normalizeCtcNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/**
 * A time: an instant that keeps the offset it states, else a wall clock, checked as a real date and time. `order`
 * sorts both; every station is in Taiwan, so a wall clock sorts on Taiwan's clock.
 */
function readClock(value: unknown): { when: Pick<CarrierEvent, 'time' | 'local_time'>; order: number } | null {
  const raw = text(value, 40);
  const match = CLOCK.exec(raw);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  if (match[7]) {
    const instant = explicitOffsetTime(raw.replace(' ', 'T'));
    return instant ? { when: { time: instant.iso }, order: instant.timestamp } : null;
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  return { when: { local_time: wall }, order: Date.parse(`${wall}+08:00`) };
}

/** The consignment's rows, newest first, staged by their codes. */
export function parseCtcReply(body: string, raw: string): CarrierResult {
  normalizeCtcNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  // A refusal or another error comes as an object with a message.
  if (isRecord(reply)) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply) || reply.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of rows`);
  if (!reply.length) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of reply) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const code = text(row.status, 60);
    if (!CODE.test(code)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a row without a status`);
    const clock = readClock(row.created_at);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    if (HIDDEN_CODES.has(code)) continue;
    const location = text(row.station, 120);
    const key = JSON.stringify([clock.when, code, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = ctcMappedStage(code);
    const event: CarrierEvent = { ...clock.when, description: ctcLabel(code) ?? code, ...(location ? { location } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}), provider_code: code };
    order.set(event, clock.order);
    events.push(event);
  }
  // The consignment exists, but every row is one the page leaves out.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => order.get(b)! - order.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    expected_delivery: null,
    events,
  };
}
