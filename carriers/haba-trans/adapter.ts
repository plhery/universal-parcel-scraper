/**
 * Haba Trans Logistique's tracking page, `haba-trans.ca/suivi/<number>`, asks `GET /api/track/<number>`. The reply
 * gives the shipment's number, current status, mode, weight, destination city, ship and estimated delivery dates, its
 * sender and recipient, partly masked, and its status changes, each `status`, `note` and `at`. A number the tracker holds no shipment under is HTTP 404 with the
 * detail "Numéro de suivi introuvable", which the page shows as not found.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { calendarDay, explicitOffsetTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { clean } from '../../core/transport/text.js';
import { habaNumber } from './number.js';
import { habaStage } from './status.js';

const CARRIER = 'haba-trans';
const PROVIDER = 'Haba Trans Logistique';
export const ORIGIN = 'https://haba-trans.ca';
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 200;
// The tracker's statuses are words, with a slash in its problem status; a stored one is read as written.
const STATUS = /^[\p{L}][\p{L} '’/-]{1,60}$/u;
const NOT_FOUND = /^Numéro de suivi introuvable/u;
const CHALLENGE = /\/cdn-cgi\/challenge-platform\/|\b_cf_chl_opt\b|<title>Just a moment/iu;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function status(value: unknown): string {
  const label = typeof value === 'string' ? clean(value, 80) : '';
  if (!STATUS.test(label)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid status`);
  return label;
}

/** An instant the tracker writes with its offset. */
function instant(value: unknown): string {
  const written = explicitOffsetTime(value);
  if (!written) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid time`);
  return written.iso;
}

/** A calendar date, `2026-08-29`, as the tracker keeps the estimated delivery date. */
function day(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match || !calendarDay(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid date`);
  }
  return value as string;
}

/**
 * The shipment the tracker holds for the number asked, from its reply. The history is read as the page reads it:
 * each change at its instant, with its note when the office wrote one, newest first here.
 */
export function parseHabaReply(reply: unknown, raw: string): CarrierResult {
  const number = habaNumber(raw);
  if (!isRecord(reply)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (typeof reply.tracking_number !== 'string' || reply.tracking_number.trim().toUpperCase() !== number) {
    throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);
  }
  const current = status(reply.status);
  if (!Array.isArray(reply.history) || reply.history.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of reply.history as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history row`);
    const label = status(row.status);
    const time = instant(row.at);
    const note = typeof row.note === 'string' ? clean(row.note, 300) : '';
    const key = `${time} ${label} ${note}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = habaStage(label);
    events.push({ time, description: note ? `${label}: ${note}` : label, provider_code: label,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
  }
  events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));

  const stage = habaStage(current);
  const expected = day(reply.estimated_delivery);
  // The firm ships from Canada to Abidjan alone.
  const city = typeof reply.destination_city === 'string' ? clean(reply.destination_city, 80) : '';
  const destination = /^abidjan$/iu.test(city) ? 'CI' : undefined;
  // "Aya T*****": the first name in full, and stars for the rest. The recipient's address is the city again.
  const recipient = isRecord(reply.recipient) && typeof reply.recipient.name === 'string' ? clean(reply.recipient.name, 120) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: current,
    last_status_text: current,
    last_update: events[0]?.time ?? null,
    expected_delivery: stage === 'delivered' ? null : expected,
    ...(/\p{L}{2}/u.test(recipient) ? { receiver_name: recipient } : {}),
    ...(/\p{L}{2}/u.test(city) ? { receiver_address: city } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(typeof reply.weight_kg === 'number' && reply.weight_kg > 0 ? { weight_kg: reply.weight_kg } : {}),
    events,
  };
}

/** The tracker's lookup for the number. HTTP 200 is a shipment; HTTP 404 is not found only with the tracker's own words. */
async function lookup(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${ORIGIN}/api/track/${encodeURIComponent(number)}`, {
    method: 'GET', signal,
    headers: { Accept: 'application/json', Referer: `${ORIGIN}/suivi/${encodeURIComponent(number)}`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 429, 500, 502, 503, 504] });
  signal.throwIfAborted();
  if (response.status === 429) throw new RateLimitedError(CARRIER, retryAfterMs(response.headers.get('retry-after')));
  if (response.status === 403 && response.headers.get('cf-mitigated') === 'challenge') {
    throw new ChallengeError(CARRIER, `${PROVIDER} asked for a verification`, { status: 403 });
  }
  if (response.status !== 200 && response.status !== 404) {
    throw new TransportError(CARRIER, `${PROVIDER} tracking is unavailable`, { status: response.status });
  }
  const text = decodeText(bytes, 'utf-8');
  // Cloudflare fronts the tracker: its interstitial, even under HTTP 200, is a block, never an answer.
  if (CHALLENGE.test(text)) throw new ChallengeError(CARRIER, `${PROVIDER} asked for a verification`, { status: response.status });
  let reply: unknown;
  try {
    reply = JSON.parse(text);
  } catch {
    if (response.status === 404) throw new TransportError(CARRIER, `${PROVIDER} tracking is unavailable`, { status: 404 });
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (response.status === 404) {
    // A missing route answers {"detail":"Not Found"}: a tracker out of service, never an absent shipment.
    if (isRecord(reply) && typeof reply.detail === 'string' && NOT_FOUND.test(reply.detail.trim())) {
      throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking is unavailable`, { status: 404 });
  }
  return parseHabaReply(reply, number);
}

/** The tracker: the page's lookup, and once more when it fails to reach the server or hangs. */
export class HabaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = habaNumber(raw);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => lookup(number, this.options, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => lookup(number, this.options, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HabaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => habaNumber(number))),
  };
};
