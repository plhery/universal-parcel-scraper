/**
 * Famous Pacific Shipping Australia's tracking page, `track.fpsaus.com.au`, posts `{trackingNumber, customerEmail}` as
 * JSON to its own `/api/track`. The reply is `{success, data}` with the shipment (`number`, `status`, `mode`, `origin`,
 * `destination`, `estimatedArrival`, `lastUpdated`) and its milestones (`description`, `location`, `date`,
 * `completed`), or `{success: false, error: {code}}`: HTTP 404 with `not_found` for a reference FPS does not hold, and
 * HTTP 409 when the reference matches more than one shipment.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'fps-australia';
const PROVIDER = 'FPS Australia';
const ORIGIN = 'https://track.fpsaus.com.au';
const LOOKUP = `${ORIGIN}/api/track`;
const MAX_BYTES = 256 * 1024;
const MAX_MILESTONES = 100;
// The page takes 5 to 50 characters and ignores spaces: a job number, a house bill or a container number.
const NUMBER = /^(?=[A-Z/-]*\d)[A-Z0-9/-]{5,50}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required/i;
// No wording of the firm's own has been seen: milestones take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// The page prints a milestone's date as the server gives it. The forms read: ISO 8601 with or without an offset, the
// Australian day-first 20/11/2026 and 20 Nov 2026, each with or without a time of day.
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const DAY_FIRST = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?$/i;
const WRITTEN = /^(?:[A-Z]{3,9},?\s+)?(\d{1,2})\s+([A-Z]{3,9})\.?,?\s+(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?$/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: number) => String(value).padStart(2, '0');

/** An FPS reference, upper case and without spaces, as the page sends it. */
export function normalizeFpsAustraliaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} references are 5 to 50 letters, digits, hyphens and slashes`);
  return number;
}

/** A checked calendar day and time of day, written as a wall clock, or as a day alone when the date has no time. */
function wallClock(year: number, month: number, day: number, clock?: [number, number, number]): string {
  const [hour, minute, second] = clock ?? [0, 0, 0];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid milestone date`);
  }
  const date = `${year}-${pad(month)}-${pad(day)}`;
  return clock ? `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}` : date;
}

/** A time of day from its parts, on the 24-hour clock or with AM/PM. */
function clockOf(hour?: string, minute?: string, second?: string, meridiem?: string): [number, number, number] | undefined {
  if (hour === undefined || minute === undefined) return undefined;
  let hours = Number(hour);
  if (meridiem) {
    if (hours < 1 || hours > 12) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid milestone date`);
    hours = (hours % 12) + (meridiem.toUpperCase() === 'PM' ? 12 : 0);
  }
  return [hours, Number(minute), Number(second ?? 0)];
}

/**
 * A milestone's date: an instant in `time` when it carries an offset, otherwise the wall clock (or day) it shows in
 * `local_time`. A date in no form the adapter knows is an error rather than a guess.
 */
export function milestoneClock(value: string): Pick<CarrierEvent, 'time' | 'local_time'> {
  const iso = ISO.exec(value);
  if (iso) {
    const local = wallClock(Number(iso[1]), Number(iso[2]), Number(iso[3]), clockOf(iso[4], iso[5], iso[6]));
    if (!iso[7]) return { local_time: local };
    const offset = iso[7] === 'Z' ? 'Z' : `${iso[7].slice(0, 3)}:${iso[7].slice(-2)}`;
    return { time: `${local.length === 10 ? `${local}T00:00:00` : local}${offset}` };
  }
  const dayFirst = DAY_FIRST.exec(value);
  if (dayFirst) {
    return { local_time: wallClock(Number(dayFirst[3]), Number(dayFirst[2]), Number(dayFirst[1]),
      clockOf(dayFirst[4], dayFirst[5], dayFirst[6], dayFirst[7])) };
  }
  const written = WRITTEN.exec(value);
  const month = written ? MONTHS.indexOf(written[2]!.slice(0, 3).toLowerCase()) + 1 : 0;
  if (written && month) {
    return { local_time: wallClock(Number(written[3]), month, Number(written[1]), clockOf(written[4], written[5], written[6], written[7])) };
  }
  throw new SchemaError(CARRIER, `${PROVIDER} returned a milestone date in an unknown form`);
}

/**
 * The reply for one reference. Only HTTP 404 with the error code `not_found` is not found; a reference that matches
 * several shipments is inconclusive. The completed milestones with a date are the history, in the page's order along
 * the route and newest first; milestones still to come are not events. Each is staged by the shared wording rules.
 */
export function parseFpsAustraliaReply(body: string, status: number, raw: string): CarrierResult {
  normalizeFpsAustraliaNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.success !== true) {
    const code = isRecord(payload.error) ? text(payload.error.code, 40) : '';
    if (status === 404 && code === 'not_found') throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this reference`);
    if (status === 409) throw new IndeterminateError(CARRIER, `${PROVIDER} holds more than one shipment under this reference`);
    throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  }
  if (status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status });
  const data = payload.data;
  if (!isRecord(data) || !isRecord(data.shipment)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid shipment`);
  const milestones = data.milestones ?? [];
  if (!Array.isArray(milestones) || milestones.length > MAX_MILESTONES) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid milestones`);

  const events: CarrierEvent[] = [];
  for (const milestone of milestones) {
    if (!isRecord(milestone)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid milestone`);
    const description = text(milestone.description, 300);
    const date = text(milestone.date, 60);
    if (milestone.completed !== true || !description || !date) continue;
    const location = text(milestone.location, 160);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...milestoneClock(date), description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the shipment without a completed milestone`, { reason: 'listed' });
  events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: text(data.shipment.status, 200) || latest.description!,
    last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time! }),
    expected_delivery: null,
    // The page's script prints it as it comes: no reply has shown its form, nor whether it is the port's or the door's.
    ...(stage === 'delivered' ? {} : unreadEstimates({ 'data.shipment.estimatedArrival': data.shipment.estimatedArrival })),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the reference. */
async function readFpsAustralia(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: JSON.stringify({ trackingNumber: number, customerEmail: '' }),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: ORIGIN, Referer: `${ORIGIN}/`,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 409, 410, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (response.status === 404 || response.status === 409 || response.status === 200) return parseFpsAustraliaReply(body, response.status, number);
  if (response.status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
  throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class FpsAustraliaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeFpsAustraliaNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readFpsAustralia(number,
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
  const tracker = new FpsAustraliaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeFpsAustraliaNumber(number))),
  };
};
