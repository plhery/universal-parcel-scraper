/**
 * ShaQ Express's tracker, `GET iam.shaqexpress.com/v2/en/tracking/<number>`. Its package page's script reads the
 * package from `data` (or the reply itself): its number (`trackingNumber`), a status, the shop that sends it
 * (`partner`), the customer, the sender's address, a delivery window (`eta`) and its steps (`trackingHistory`, each a `name`, a `description` and a
 * `date`; steps not reached yet have no date). A number it holds nothing for gets HTTP 400 with the message
 * "Package not found".
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const PROVIDER = 'ShaQ Express';
// A package's reply is a few kilobytes.
export const SHAQ_MAX_BYTES = 256 * 1024;
const MAX_STEPS = 200;
// No public page shows a number's layout: letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,32}$/;
const NOT_FOUND = /^package not found\.?$/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha/i;
// "2024-08-16 - 2024-08-19": the first and the last day of the delivery window.
const WINDOW = /^(\d{4})-(\d{2})-(\d{2})\s+-\s+(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;

const squeeze = (value: string) => value.toUpperCase().replace(/[\s-]+/g, '');

/** A ShaQ Express number, upper case and without spaces or hyphens. */
export function normalizeShaqNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 32 letters and digits`);
  return number;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

const notFound = (reply: unknown): boolean => isRecord(reply) && NOT_FOUND.test(clean(reply.message, 200));

/** The tracker's answer to a lookup it refused, with HTTP 400 or 404. */
export function parseShaqRefusal(body: string, status: number): never {
  if (notFound(json(body))) throw new NotFoundError(PROVIDER);
  // "The route … could not be found", or anything else, is a moved service rather than a missing package.
  throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
}

/** A step's time: an instant when the API states its offset, else its wall clock. Null for a step not reached. */
function when(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = explicitOffsetTime(value);
  if (parsed) return { time: parsed.iso };
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  if (match) {
    const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
    const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (check.getUTCMonth() === month - 1 && check.getUTCDate() === day && check.getUTCHours() === hour && check.getUTCMinutes() === minute) {
      return { local_time: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` };
    }
  }
  throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
}

// Ghana keeps UTC all year, so a wall clock orders with the instants as if it were one.
const order = (event: CarrierEvent): number => Date.parse(event.time ?? `${event.local_time}Z`);

function staged(wording: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? {} : { stage: classified.stage, stage_source: classified.source };
}

/** The package's dated steps, newest first, each under its name. Its description, which can name the rider, stays out. */
function history(parcel: Record<string, unknown>): CarrierEvent[] {
  const rows = parcel.trackingHistory ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_STEPS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const description = clean(row.name, 200) || clean(row.description, 200);
    const at = when(row.date);
    if (!description || !at) continue;
    const key = JSON.stringify([at, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ ...at, description, ...staged(description) });
  }
  return events.sort((a, b) => order(b) - order(a));
}

/** The delivery window's days. A window written otherwise is named as unread. */
function estimate(value: unknown): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from' | 'unread_estimates' | 'unread_estimate_values'> {
  const [fromYear, fromMonth, fromDay, toYear, toMonth, toDay] = WINDOW.exec(clean(value, 60))?.slice(1).map(Number) ?? [];
  const from = calendarDay(fromYear!, fromMonth!, fromDay!);
  const to = calendarDay(toYear!, toMonth!, toDay!);
  if (!from || !to || from > to) return { expected_delivery: null, ...unreadEstimates({ 'data.eta': value }) };
  return { expected_delivery: to, ...(from < to ? { expected_delivery_from: from } : {}) };
}

/** The package the tracker returned for the number, bound to that number. */
export function parseShaqReply(body: string, raw: string): CarrierResult {
  const number = normalizeShaqNumber(raw);
  const reply = json(body);
  if (notFound(reply) && isRecord(reply) && (!reply.data || (Array.isArray(reply.data) && !reply.data.length))) throw new NotFoundError(PROVIDER);
  const parcel = isRecord(reply) && 'data' in reply ? reply.data : reply;
  const asked = isRecord(parcel) ? clean(parcel.trackingNumber ?? parcel.tracking_number, 64) : '';
  if (!isRecord(parcel) || !asked) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid package`);
  if (squeeze(asked).replace(/^#/, '') !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const events = history(parcel);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the package without dated steps`, { reason: 'listed' });
  const latest = events[0]!;
  const status = clean(parcel.status, 120).replace(/_/g, ' ');
  // The package's own status says where it stands; the newest staged step stands in when the rules do not stage it.
  const own = status ? staged(status) : {};
  const lead = leadingScan(events, statusMap);
  const stage = (own.stage ?? lead?.stage) as Stage | undefined;
  const source = own.stage ? own.stage_source : lead?.stage_source;
  const recipient = clean(parcel.customerName, 200);
  const shop = clean(parcel.partner, 200);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: status || latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' || stage === 'returned' ? { expected_delivery: null } : estimate(parcel.eta)),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(shop ? { sender_name: shop } : {}),
    events,
  };
}
