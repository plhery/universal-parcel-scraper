/**
 * ASAP Couriers' tracking page, `asapcouriers.gr/tracking?number=<number>`, renders on the server: a number it does
 * not know gets an error notice, one it knows a `#tracking-card` whose `data-serial` names the shipment. The page's
 * script (`assets/cache/tracking.*.js`) then asks `GET /api/public/tracking-events.php?serial=<serial>`, which answers
 * `{ok, source, events}`: each event's `reason_code`, `description` and `event_datetime`, newest first, with the
 * recipient who signed, the address, the cash on delivery and the driver's name. pack-man.gr leads to this tracker,
 * which holds Pack-Man's vouchers.
 */
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import { DateTime } from 'luxon';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { zonedTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { asapReasonText, statusMap } from './status.js';

const CARRIER = 'asap-couriers';
const PROVIDER = 'ASAP Couriers';
const ORIGIN = 'https://asapcouriers.gr';
const MAX_PAGE_BYTES = 512 * 1024;
const MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The page takes up to 10 numbers separated by commas; one number here, of 4 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
// A Pack-Man voucher without the hyphen after its letter, which normalized numbers drop and the page needs.
const VOUCHER = /^([A-Z])(\d{8})$/;
const ZONE = 'Europe/Athens';
const NOT_FOUND = /Δεν βρέθηκε αποστολή με αυτόν τον αριθμό/;
const CARD = /<[a-z]+\b[^>]*\bid=["']tracking-card["'][^>]*>/i;
const SERIAL = /\bdata-serial=["']([^"'<>]{1,80})["']/i;
const SEARCH_FORM = /id=["']tracking-search-form["']/;
// `event_datetime`, which the script reads with its space replaced by a T: a clock without an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required|captcha/i;
const pad = (value: number) => String(value).padStart(2, '0');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An ASAP Couriers voucher number, upper case and without spaces, and a Pack-Man voucher with its hyphen. */
export function normalizeAsapNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number.replace(VOUCHER, '$1-$2');
}

/**
 * The tracking page for one number: the serial its card names, or not found on the page's own notice. A page with
 * neither, or no search form, is not the tracker's answer.
 */
export function readAsapPage(html: string): string {
  const page = html.slice(0, MAX_PAGE_BYTES);
  const card = CARD.exec(page);
  if (card) {
    const serial = SERIAL.exec(card[0])?.[1]?.trim();
    if (!serial) throw new SchemaError(CARRIER, `${PROVIDER} showed a shipment without its serial`);
    return serial;
  }
  if (SEARCH_FORM.test(page) && NOT_FOUND.test(page)) throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
  if (CHALLENGE.test(page)) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
  throw new SchemaError(CARRIER, `${PROVIDER} returned a page without a shipment or its not-found notice`);
}

function clockOf(value: unknown): string | undefined {
  const parts = CLOCK.exec(text(value, 40));
  if (!parts) return undefined;
  const part = (index: number) => Number(parts[index] ?? 0);
  const [year, month, day, hour, minute, second] = [part(1), part(2), part(3), part(4), part(5), part(6)] as const;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (year < 2000 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return undefined;
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** A clock of the history the tracker keeps, on UTC, as an instant at Athens' offset. */
function storedTime(clock: string): string {
  const instant = zonedTime(clock, "yyyy-MM-dd'T'HH:mm:ss", 'UTC');
  if (!instant) throw new SchemaError(CARRIER, `${PROVIDER} returned an event without its time`);
  return DateTime.fromMillis(instant.timestamp, { zone: ZONE }).toISO({ suppressMilliseconds: true })!;
}

/**
 * The events reply for a shipment's serial. `ok: false` is the page's "history could not be loaded", never not found.
 * Each event keeps the page's label (its `description`, else the script's wording for its reason code), staged by its
 * wording and code, newest first. The history the tracker keeps, `source: "db"`, is on UTC: the page renders it on
 * Athens' clock, three hours on in summer. Another source's clock, which no page shows, stays a wall clock. Who
 * took the parcel, its address and the driver of the round are read; the cash on delivery has no field.
 */
export function parseAsapEvents(body: string): CarrierResult {
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned events that are not JSON`);
  }
  if (!isRecord(payload) || typeof payload.ok !== 'boolean') throw new SchemaError(CARRIER, `${PROVIDER} returned invalid events`);
  if (!payload.ok || !Array.isArray(payload.events)) {
    throw new TransportError(CARRIER, `${PROVIDER} could not load the shipment's history${typeof payload.error === 'string' ? `: ${clean(payload.error, 80)}` : ''}`);
  }
  if (payload.events.length > MAX_EVENTS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many events`);
  const stored = payload.source === 'db';
  const seen = new Set<string>();
  const rows = payload.events.map((row, index) => {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid event`);
    const raw = typeof row.reason_code === 'number' || typeof row.reason_code === 'string' ? String(row.reason_code) : '';
    // The script reads the code with parseInt, 0 when it has none.
    const code = String(Number.parseInt(raw, 10) || 0);
    const clock = clockOf(row.event_datetime);
    const description = text(row.description, 300) || asapReasonText(code) || `Status ${code}`;
    if (!clock) throw new SchemaError(CARRIER, `${PROVIDER} returned an event without its time`);
    const stage = statusMap.stage(code, description);
    const event: CarrierEvent = { ...(stored ? { time: storedTime(clock) } : { local_time: clock }), description, provider_code: code,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    return { index, clock, event, takenBy: text(row.delivered_to, 120), address: text(row.delivery_address, 200), driver: text(row.driver_name, 120) };
  }).filter(({ clock, event }) => {
    const key = `${clock}|${event.provider_code}|${event.description}`;
    return !seen.has(key) && Boolean(seen.add(key));
  }).sort((a, b) => b.clock.localeCompare(a.clock) || a.index - b.index);
  const events = rows.map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the shipment without updates yet`, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? rows.find(({ event }) => event.stage === 'delivered')?.takenBy : '';
  const address = rows.find((row) => row.address)?.address;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    provider_code: latest.provider_code!,
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(stage === 'delivered' && lead!.time ? { delivered_at: lead!.time } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...courierFields(rows.map(({ event, driver }) => event.stage === 'registered' || event.stage === 'accepted' ? null : { name: driver })),
    events,
  };
}

type Options = { fetcher?: typeof fetch; userAgent?: string };

async function get(url: string, referer: string, accept: string, maxBytes: number, options: Options, signal: AbortSignal, timeoutMs: number) {
  const { response, bytes } = await fetchBounded(url, { method: 'GET', signal,
    headers: { Accept: accept, Referer: referer, 'User-Agent': userAgentOf(options.userAgent) } },
  { provider: CARRIER, fetcher: options.fetcher, maxBytes, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (response.status === 429) throw new RateLimitedError(CARRIER);
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new TransportError(CARRIER, `${PROVIDER} tracking is unavailable`, { status: response.status });
  }
  return body;
}

/** One lookup: the tracking page for the number, then the events of the shipment its card names. */
async function readAsap(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const started = Date.now();
  const page = `${ORIGIN}/tracking?number=${encodeURIComponent(number)}`;
  const serial = readAsapPage(await get(page, `${ORIGIN}/tracking`, 'text/html,application/xhtml+xml', MAX_PAGE_BYTES, options, signal, timeoutMs / 2));
  const remaining = Math.max(1, timeoutMs - (Date.now() - started));
  return parseAsapEvents(await get(`${ORIGIN}/api/public/tracking-events.php?serial=${encodeURIComponent(serial)}`, page,
    'application/json', MAX_BYTES, options, signal, remaining));
}

/**
 * The tracker: one lookup, and one more when the first fails to reach the server or hangs. `carrier` names the
 * carrier whose steps it records, Pack-Man's for its vouchers.
 */
export class AsapTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; carrier?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAsapNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readAsap(number,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.options.carrier ?? CARRIER, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AsapTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
