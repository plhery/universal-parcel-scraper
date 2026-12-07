/**
 * Penguin Box's tracker. The tracking page at penguinbox.cz asks `app.penguinbox.cz/api/trace?shipment=` for one
 * shipment ID, which answers the ID (`reservation_id`), its states oldest first (`history`: a Czech `title`, its
 * code `external_status`, its time `created_at` and, for an extended reservation, the time added in
 * `renewal.minutes`) and, while the
 * reservation can be extended, its terms (`renewal_data`). An ID it does not know gets HTTP 404 and the type
 * `NotFound`; a numeric one it holds nothing for gets its own ID back with no states, which the page also shows
 * as "Zásilka nebyla nalezena", "shipment not found".
 *
 * The page hands a state's time to the browser's clock unchanged, so a time without an offset is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Penguin Box';
// A shipment's reply is a few kilobytes.
export const PENGUIN_BOX_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// No page states the layout: 4 to 30 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,30}$/;
// "2026-03-10T13:21:37.000000Z", "2026-03-10 14:21:37" or another ISO time, seconds and offset optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

// A state's code: "WaitForDelivery", "PickUp".
const CODE = /^[A-Za-z]{2,40}$/;
/** The stage of each state code, as statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** Penguin Box's state codes, read by statuses.json; a state without a known code is staged by the shared rules. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODES.get(code) : undefined), gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
// The tracker writes an ID as "Y-" and digits; one typed without the hyphen names the same shipment.
const bare = (value: string) => squeeze(value).replace(/-/g, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Penguin Box shipment ID, upper case and without spaces. */
export function normalizePenguinBoxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} shipment IDs are 4 to 30 letters, digits and hyphens`);
  return number;
}

/** A state's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid state time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid state time`);
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** The time an extension adds, as the page words it after the title: "o 1 den a 2 hodiny". */
function renewalWords(renewal: unknown): string {
  if (renewal === null || renewal === undefined) return '';
  if (!isRecord(renewal)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid extension`);
  const minutes = renewal.minutes;
  if (minutes === null || minutes === undefined || minutes === 0) return '';
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid extension`);
  }
  const plural = (count: number, forms: readonly [string, string, string]) =>
    `${count} ${count === 1 ? forms[0] : count >= 2 && count <= 4 ? forms[1] : forms[2]}`;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const parts = [...(days > 0 ? [plural(days, ['den', 'dny', 'dnů'])] : []), ...(hours > 0 ? [plural(hours, ['hodina', 'hodiny', 'hodin'])] : [])];
  return parts.length ? `o ${parts.join(' a ')}` : '';
}

/** The tracker's reply for one shipment ID, with the HTTP status it came with: its states newest first. */
export function parsePenguinBoxReply(body: string, raw: string, status = 200): CarrierResult {
  const number = normalizePenguinBoxNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    // A 404 page instead of the route's JSON is a moved service, not a missing parcel.
    if (status === 404) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (status === 404) {
    if (reply.type === 'NotFound') throw new NotFoundError(PROVIDER);
    throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
  }
  if (typeof reply.type === 'string') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const id = reply.reservation_id;
  if (typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id))) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the shipment ID`);
  }
  // A run of digits can resolve to another shipment: its reply is not this one's.
  if (bare(String(id)) !== bare(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  const states = reply.history ?? [];
  const renewal = reply.renewal_data ?? null;
  if (!Array.isArray(states) || states.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  if (renewal !== null && !isRecord(renewal)) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid reservation terms`);
  // The page shows a shipment without states as not found; one it can still extend is known.
  if (!states.length && !renewal) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const state of states) {
    if (!isRecord(state)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid state`);
    const title = text(state.title, 300);
    if (!title) continue;
    const description = [title, renewalWords(state.renewal)].filter(Boolean).join(' ');
    const when = readClock(state.created_at);
    const key = JSON.stringify([when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const code = text(state.external_status, 40);
    const known = CODE.test(code) ? code : undefined;
    const mapped = known ? CODES.get(known) : undefined;
    const worded = mapped ? { stage: mapped, source: 'carrier_map' as const } : classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(known ? { provider_code: known } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page shows them; the reply's order, oldest first, breaks ties.
  events.reverse();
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
