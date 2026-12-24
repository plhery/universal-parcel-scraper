/**
 * E-Pick's tracker. The tracking page at app.e-pick.com.ar asks `e-pick.com.ar/api/orders/tracking/<number>`
 * for an operation number. The reply is a summary (`stage`, `stageType`, a sentence in `message`, and
 * in `serviceTracking` the tracking page of a carrier the parcel was handed to, or false) and the events
 * (`events`: `estado`, a code, and `created_at`, an instant the page shows in Buenos Aires time). An
 * event also carries the delivery window, short and long remarks, who received the parcel, a map point
 * and the other carrier's code. A number E-Pick does not hold gets no events and the message
 * "PAQUETE INEXISTENTE. No registramos paquetes con el código de operación ingresado."
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { epickCode, epickLabel, epickStage, statusMap } from './status.js';

export const PROVIDER = 'E-Pick';
export const EPICK_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The tracking page's own check: 5 to 30 letters, digits and hyphens, without spaces.
const NUMBER = /^[A-Z0-9-]{5,30}$/;
// The page's words for a number it does not hold.
const UNKNOWN = /inexistente|no registramos/i;
// An ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An E-Pick operation number, upper case and without spaces, as the tracking page sends it. */
export function normalizeEpickNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 30 letters, digits and hyphens`);
  return number;
}

/** An event's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/**
 * The delivery window of the newest event that has one, while the parcel is on its way and the window ends after its
 * newest event. No reply has shown how a window is written: two instants are read, and another form is named as an
 * estimate not read.
 */
function deliveryWindow(entries: readonly Record<string, unknown>[], stage: Stage | undefined, latest: CarrierEvent):
Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from' | 'unread_estimates' | 'unread_estimate_values'> {
  const moving = !stage || ['pending', 'in_transit', 'out_for_delivery'].includes(languageStageStatus(stage));
  const at = (entry: Record<string, unknown>) => readClock(entry.created_at)?.time ?? '';
  const [newest] = entries.filter((entry) => entry.eta_start || entry.eta_end).sort((a, b) => at(b).localeCompare(at(a)));
  if (!moving || !newest) return { expected_delivery: null };
  const from = readClock(newest.eta_start)?.time;
  const to = readClock(newest.eta_end)?.time;
  if (!from || !to) return { expected_delivery: null, ...unreadEstimates({ 'events.eta_start': newest.eta_start, 'events.eta_end': newest.eta_end }) };
  return latest.time && from < to && to > latest.time ? { expected_delivery: to, expected_delivery_from: from } : { expected_delivery: null };
}

/**
 * The reply for one number: its events newest first, each worded by the page's label for its code
 * and staged by the code, and the parcel's stage from the newest event that moves it. The reply does
 * not echo the number.
 */
export function parseEpickReply(body: string, raw: string): CarrierResult {
  normalizeEpickNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !Array.isArray(reply.events) || reply.events.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  const message = text(reply.message, 500);
  if (!reply.events.length) {
    if (UNKNOWN.test(message)) throw new NotFoundError(PROVIDER);
    if (!message) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without a parcel or a message`);
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const entries: Record<string, unknown>[] = [];
  // Who received the parcel, by the event of its delivery.
  const receivers = new Map<CarrierEvent, string>();
  for (const entry of reply.events) {
    if (!isRecord(entry)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    entries.push(entry);
    const code = epickCode(text(entry.estado, 80));
    if (!code) throw new SchemaError(PROVIDER, `${PROVIDER} returned an event without a code`);
    const when = readClock(entry.created_at);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const key = JSON.stringify([when, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    // The short remark says why, as for a failed delivery; the long remark and the map point are not read.
    const label = epickLabel(code) ?? code;
    const remark = text(entry.short_description, 200);
    const stage = epickStage(code);
    const event: CarrierEvent = { ...when, description: remark && remark !== label ? `${label}: ${remark}` : label, provider_code: code,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    if (stage === 'delivered') receivers.set(event, text(entry.delivered_to_name, 120));
    events.push(event);
  }

  // Newest first, as the page sorts them; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? receivers.get(lead!) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...deliveryWindow(entries, stage, latest),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
