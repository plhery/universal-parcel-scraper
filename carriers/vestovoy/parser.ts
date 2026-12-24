/**
 * Vestovoy's tracker, a form of the PostService platform at `nextgen2.postsrvs.ru/lk2/5/tracking/cipher`.
 * The form opens a session and posts the order code as `{"cypher": code}` to `/lk2/tracking/cipher/get`,
 * which answers JSON (as text/html): `success` false for a code it does not hold, which the form words
 * "Заказ не найден", else the order's summary rows (`order.rows`, label and value) and its history
 * (`order.trace`, rows of date and time, a column the page hides, status and note).
 *
 * The page prints a row's time as the reply gives it, so a time without an offset is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Vestovoy';
export const VESTOVOY_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The shop registers the code, so there is no layout: 4 to 40 letters, digits, spaces and dashes, with a digit.
const CODE = /^(?=[^\d]*\d)[A-ZА-ЯЁ0-9][A-ZА-ЯЁ0-9 _./-]{3,39}$/u;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// "14.03.2026 10:32", as Russian pages write a time, with or without seconds.
const DOTTED_CLOCK = /^(\d{2})\.(\d{2})\.(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** Vestovoy's statuses are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An order code, upper case, with its spaces kept as single spaces, as the shop gave it. */
export function normalizeVestovoyCode(raw: string): string {
  const code = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().trim().replace(/\s+/gu, ' ') : '';
  if (!CODE.test(code)) throw new InvalidInputError(PROVIDER, `${PROVIDER} order codes are 4 to 40 letters and digits`);
  return code;
}

/** A date and time checked as real, as a wall clock. */
function wallClock(year: string, month: string, day: string, hour: string, minute: string, second: string | undefined): string | null {
  const [y, m, d, h, min] = [year, month, day, hour, minute].map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(y, m - 1, d, h, min));
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d || check.getUTCHours() !== h || min > 59 || Number(second ?? 0) > 59) return null;
  return `${year}-${month}-${day}T${hour.padStart(2, '0')}:${minute}:${second ?? '00'}`;
}

/** A row's time: an instant when it states its offset, else a wall clock. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const raw = text(value, 40);
  const iso = ISO_CLOCK.exec(raw);
  if (iso) {
    const wall = wallClock(iso[1]!, iso[2]!, iso[3]!, iso[4]!, iso[5]!, iso[6]);
    if (!wall) return null;
    if (!iso[7]) return { local_time: wall };
    const offset = iso[7] === 'Z' ? 'Z' : iso[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  const dotted = DOTTED_CLOCK.exec(raw);
  if (!dotted) return null;
  const wall = wallClock(dotted[3]!, dotted[2]!, dotted[1]!, dotted[4]!, dotted[5]!, dotted[6]);
  return wall ? { local_time: wall } : null;
}

/** The order's summary rows under a label, whatever its case: "Получатель" and "Адрес доставки". */
function summary(rows: unknown, label: string, max: number): string {
  if (!isRecord(rows)) return '';
  const key = Object.keys(rows).find((name) => clean(name, 80).replace(/:$/, '').toLowerCase() === label);
  return key ? text(rows[key], max) : '';
}

/**
 * The order's history newest first, staged by its wording, with the recipient and the address its summary
 * rows give. The other rows and the scans' notes are dropped: the shop fills them, with phones among them.
 */
export function parseVestovoyReply(body: string, raw: string): CarrierResult {
  normalizeVestovoyCode(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, '').trim());
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.success) {
    // The platform's answer for a code it does not hold is the flag alone; anything else beside it is a refusal.
    if (Object.keys(reply).every((key) => key === 'success' || key === 'order')) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const order = reply.order;
  if (!isRecord(order)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  const trace = order.trace ?? [];
  if (!Array.isArray(trace) || trace.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of trace) {
    if (!Array.isArray(row) || row.length < 3) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history row`);
    const description = text(row[2], 300);
    if (!description) continue;
    const when = readClock(row[0]);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history time`);
    const key = JSON.stringify([when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const receiver = summary(order.rows, 'получатель', 120);
  const address = summary(order.rows, 'адрес доставки', 250);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    events,
  };
}
