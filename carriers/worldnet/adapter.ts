/**
 * Worldnet International's tracking page, tracking.lightening.co, which its site links as "Track a Shipment", asks
 * `POST api.lightening.co/tracking` with `{shipment_numbers: [...]}` and then, for a shipment's steps,
 * `GET api.lightening.co/tracking/<shipment>`. Neither needs a key or a session. The first answers a number it holds
 * nothing under with `{"error":"No entries found.","result":false}`; a shipment is a row of `trackings` named by
 * `pp_id`, and its steps are `tasks` with a date and a time in the destination's wall clock.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'worldnet';
const PROVIDER = 'Worldnet International';
export const LOOKUP = 'https://api.lightening.co/tracking';
const PAGE = 'https://tracking.lightening.co/';
const ORIGIN = 'https://tracking.lightening.co';
// A shipment's rows and steps are a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page takes letters and digits, one number per line. Taken here as 4 to 30 of them with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,30}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const NO_ENTRIES = /^no entries found\.?$/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required/i;
// No wording of the firm's own has been seen: steps take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** A Worldnet shipment number, upper case and without spaces. */
export function normalizeWorldnetNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 4 to 30 letters and digits`);
  return number;
}

function json(body: string): unknown {
  const reply = body.replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
}

/** The reply's own error, which it gives as `error` or `errors`. */
const replyError = (payload: Record<string, unknown>) => text(payload.error, 200) || text(payload.errors, 200);

/** A step's wall clock from its date and time, or undefined for a step not completed yet. */
function stepClock(date: unknown, time: unknown): string | undefined {
  const day = text(date, 20);
  const clock = text(time, 20);
  if (!day && !clock) return undefined;
  const dateMatch = DATE.exec(day);
  const timeMatch = TIME.exec(clock);
  if (!dateMatch || !timeMatch) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid step time`);
  const [year, month, dayOfMonth] = dateMatch.slice(1, 4).map(Number) as [number, number, number];
  const [hour, minute] = timeMatch.slice(1, 3).map(Number) as [number, number];
  const second = Number(timeMatch[3] ?? 0);
  const parsed = new Date(Date.UTC(year, month - 1, dayOfMonth, hour, minute, second));
  if (year < 2001 || parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== dayOfMonth
    || parsed.getUTCHours() !== hour || parsed.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid step time`);
  }
  return `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}T${timeMatch[1]}:${timeMatch[2]}:${timeMatch[3] ?? '00'}`;
}

export interface WorldnetShipment {
  /** The shipment number the row names, which the step lookup takes. */
  shipment: string;
  status: string;
  destinationCountry?: string;
  destinationCity?: string;
  /** Who signed, which the page shows as "Signed By". */
  signer?: string;
  /** The day, with its hour when there is one, that the page shows as "Estimated Delivery Date/Time" until someone signs. */
  estimate?: string;
}

/**
 * The first reply, for one number. "No entries found." is a number the firm holds nothing under, as is a row the
 * reply marks with its own not-found error; any other error is an unfinished lookup. Only the row named by the
 * number asked is read.
 */
export function parseWorldnetShipment(body: string, raw: string): WorldnetShipment {
  const number = normalizeWorldnetNumber(raw);
  const payload = json(body);
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.result === false) {
    if (NO_ENTRIES.test(replyError(payload))) throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
    throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  }
  const rows = payload.trackings;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid shipment list`);
  if (!rows.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
  const row = (rows as unknown[]).find((candidate) => isRecord(candidate) && text(candidate.pp_id, 64).toUpperCase().replace(/\s+/gu, '') === number);
  if (!isRecord(row)) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);
  const error = text(row.error, 200);
  if (error) {
    if (NO_ENTRIES.test(error) || /\bnot found\b/i.test(error)) throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
    throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  }
  const country = text(row.destination_country, 8).toUpperCase();
  const city = text(row.destination_city, 120), signer = text(row.recipient, 120);
  // The page labels `actual_delivery_date` an estimate while `recipient` is empty.
  const day = DATE.exec(text(row.actual_delivery_date, 20));
  const planned = day && !signer ? calendarDay(Number(day[1]), Number(day[2]), Number(day[3])) : null;
  const hour = planned ? /^(?:[01]\d|2[0-3]):[0-5]\d/.exec(text(row.actual_delivery_time, 20))?.[0] : undefined;
  // Midnight stands for a day without its hour.
  const estimate = planned && hour && hour !== '00:00' ? `${planned} ${hour}` : planned;
  return { shipment: text(row.pp_id, 64), status: text(row.status, 200), ...(/^[A-Z]{2}$/.test(country) ? { destinationCountry: country } : {}),
    ...(city ? { destinationCity: city } : {}), ...(signer.length > 1 ? { signer } : {}), ...(estimate ? { estimate } : {}) };
}

/**
 * The shipment's steps, newest first, each with its name and wall clock, staged by the shared wording rules. A step
 * with neither date nor time is one not completed yet, and is left out.
 */
export function parseWorldnetSteps(body: string): CarrierEvent[] {
  const payload = json(body);
  if (!isRecord(payload) || payload.result === false) throw new IndeterminateError(CARRIER, `${PROVIDER} did not return the shipment's steps`);
  const tasks = payload.tasks;
  if (!Array.isArray(tasks) || tasks.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid step list`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const task of tasks as unknown[]) {
    if (!isRecord(task)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid step`);
    const localTime = stepClock(task.completed_date, task.completed_time);
    const description = text(task.name, 500);
    if (!localTime || !description) continue;
    const key = JSON.stringify([localTime, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: localTime, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  return events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
}

/**
 * The shipment from its row and its steps. The row's status is the current one; where its wording names no stage,
 * the newest staged step does. A shipment with neither steps nor status is listed without a history.
 */
export function worldnetResult(shipment: WorldnetShipment, events: CarrierEvent[]): CarrierResult {
  const latest = events[0];
  if (!latest && !shipment.status) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the shipment without a history`, { reason: 'listed' });
  const worded = shipment.status ? classifyWording(shipment.status, 'in_transit') : undefined;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = (worded && worded.source !== 'none' ? worded.stage : lead?.stage) as Stage | undefined;
  const source = worded && worded.source !== 'none' ? worded.source : lead?.stage_source;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: shipment.status || latest!.description!,
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time! } : {}),
    // The page keeps the estimate beside a shipment that is held, refused or waiting for collection.
    expected_delivery: stage && ['delivered', 'returned', 'exception', 'ready_for_pickup'].includes(stage) ? null : shipment.estimate ?? null,
    ...(shipment.destinationCountry ? { destination_country: shipment.destinationCountry } : {}),
    ...(shipment.destinationCity ? { receiver_address: shipment.destinationCity } : {}),
    ...(stage === 'delivered' && shipment.signer ? { signed_by: shipment.signer } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}

interface Options { fetcher?: typeof fetch; userAgent?: string }

/** One request; only HTTP 200 is an answer. */
async function ask(url: string, init: RequestInit, options: Options, signal: AbortSignal, timeoutMs: number): Promise<string> {
  const { response, bytes } = await fetchBounded(url, { ...init, signal,
    headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(options.userAgent), Origin: ORIGIN, Referer: PAGE,
      ...(init.headers as Record<string, string> | undefined) } },
  { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410, 429] });
  if (response.status === 429) {
    throw new RateLimitedError(CARRIER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }));
  }
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return decodeText(bytes, 'utf-8');
}

/** One lookup: the shipment's row, then its steps, as the page asks them. */
async function readWorldnet(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const deadline = Date.now() + timeoutMs;
  const shipment = parseWorldnetShipment(await ask(LOOKUP, { method: 'POST', body: JSON.stringify({ shipment_numbers: [number] }),
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' } }, options, signal, timeoutMs / 2), number);
  const steps = await ask(`${LOOKUP}/${encodeURIComponent(shipment.shipment)}`, { method: 'GET' }, options, signal, deadline - Date.now());
  return worldnetResult(shipment, parseWorldnetSteps(steps));
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class WorldnetTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeWorldnetNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readWorldnet(number,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new WorldnetTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeWorldnetNumber(number))),
  };
};
