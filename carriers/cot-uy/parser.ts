/**
 * COT Encomiendas' tracker. The page at www.cot.com.uy/encomiendas asks
 * `api.cot.com.uy/api/v1/parcels/tracking?codEnc=<code>` and reads `data.movements`: each with its status, origin,
 * destination and date. The service answers every code it takes with `result` true; an unknown code gets no
 * movements, which the page words "Sin movimientos por ahora". A code the service refuses gets HTTP 400 with
 * `result` false and `ws.validation_error`.
 *
 * The replies carry no number, and the service matches the whole code only: a part of a code gets no movements.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'COT Encomiendas';
export const COT_MAX_BYTES = 256 * 1024;
export const VALIDATION_ERROR = 'ws.validation_error';
const MAX_EVENTS = 300;
// The page upper-cases the code and drops its spaces; the service takes up to 50 letters, digits, hyphens and
// underscores. COT publishes no layout; its page's example is a "COT-" code.
const NUMBER = /^(?=[A-Z_-]*\d)[A-Z0-9_-]{4,50}$/u;
// An ISO time, with or without seconds, fractions and an offset, or "2026-03-14 10:32:05".
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/u;

/** COT's statuses are Spanish wording without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A COT code, upper case and without spaces, as the page sends it. */
export function normalizeCotNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are 4 to 50 letters, digits and hyphens`);
  return number;
}

/** A movement's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const iso = ISO_CLOCK.exec(text(value, 40));
  if (!iso) return null;
  const day = calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  if (!day || Number(iso[4]) > 23 || Number(iso[5]) > 59 || Number(iso[6] ?? 0) > 59) return null;
  const wall = `${day}T${iso[4]}:${iso[5]}:${iso[6] ?? '00'}`;
  if (!iso[7]) return { local_time: wall };
  const offset = iso[7] === 'Z' ? 'Z' : iso[7].replace(/^([+-]\d{2}):?(\d{2})$/u, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

/** Whether a reply is the service's refusal of the code's shape. */
export function isValidationError(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && reply.errorName === VALIDATION_ERROR;
  } catch {
    return false;
  }
}

/**
 * The movements for one code, newest first, staged by their wording. A movement names the terminal it left from or
 * reached; one that names both is a leg between them and gets no place.
 */
export function parseCotReply(body: string, raw: string): CarrierResult {
  normalizeCotNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.trim());
  } catch (cause) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.result !== true) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const rows = isRecord(reply.data) ? reply.data.movements : undefined;
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid movements`);
  // The service lists no movement for a code it does not hold.
  if (!rows.length) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid movement`);
    const description = text(row.status, 300);
    if (!description) continue;
    const when = readClock(row.date);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid movement time`);
    const places = [text(row.origin, 120), text(row.destination, 120)].filter(Boolean);
    const location = places.length === 1 ? places[0] : undefined;
    const key = JSON.stringify([when, description, places]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned movements without statuses`);

  // Newest first, as the page lists them; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
