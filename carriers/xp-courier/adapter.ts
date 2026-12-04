/**
 * XP Courier's tracking page, `xpcourier.gr/track?identifier=<number>`, asks `GET /api/track?identifier=<number>` with
 * no cookie or token. A shipment comes back as `{events: [{Status, ExecutedOn}]}`: the back office's status code and
 * when it was recorded, the current status first. A number it does not know is HTTP 404 `{"error":"not_found"}`.
 */
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { statusMap, xpStatusText } from './status.js';

const CARRIER = 'xp-courier';
const PROVIDER = 'XP Courier';
const ORIGIN = 'https://www.xpcourier.gr';
const MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The page sends what is typed, trimmed; one number here, of 4 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const WALL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required|captcha/i;
const pad = (value: number) => String(value).padStart(2, '0');

/** An XP Courier number, upper case and without spaces. */
export function normalizeXpCourierNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/**
 * When a status was recorded. The page reads `ExecutedOn` with `new Date` and shows it on Athens' clock: one written
 * with an offset is an instant; one without is kept as the wall clock it states.
 */
function clockOf(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | undefined {
  if (typeof value !== 'string') return undefined;
  const written = value.trim();
  if (INSTANT.test(written)) {
    const time = new Date(written);
    return Number.isNaN(time.getTime()) ? undefined : { time: time.toISOString() };
  }
  const wall = WALL.exec(written);
  if (!wall) return undefined;
  const part = (index: number) => Number(wall[index] ?? 0);
  const [year, month, day, hour, minute, second] = [part(1), part(2), part(3), part(4), part(5), part(6)] as const;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return undefined;
  return { local_time: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}` };
}

const sortKey = (event: CarrierEvent) => event.time ?? event.local_time ?? '';

/**
 * The reply for one number. Its rows become scans named by the page's own Greek wording for their code, newest
 * first, a row repeated at the same time once. A code the page does not know keeps its number as the wording,
 * without a stage. The reply does not repeat the number; the request names it.
 */
export function parseXpCourierReply(body: string): CarrierResult {
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (isRecord(payload) && payload.error === 'not_found') throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
  if (!isRecord(payload) || !Array.isArray(payload.events)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.events.length > MAX_EVENTS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many events`);
  const seen = new Set<string>();
  const events = payload.events.map((row, index) => {
    if (!isRecord(row) || typeof row.Status !== 'number' || !Number.isInteger(row.Status)) {
      throw new SchemaError(CARRIER, `${PROVIDER} returned an event without its status`);
    }
    const clock = clockOf(row.ExecutedOn);
    if (!clock) throw new SchemaError(CARRIER, `${PROVIDER} returned an event without its time`);
    const code = String(row.Status);
    const stage = statusMap.stage(code, '');
    const event: CarrierEvent = { ...clock, description: xpStatusText(code) ?? code, provider_code: code,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    return { index, event };
  }).filter(({ event }) => {
    const key = `${sortKey(event)}|${event.provider_code}`;
    return !seen.has(key) && Boolean(seen.add(key));
  }).sort((a, b) => sortKey(b.event).localeCompare(sortKey(a.event)) || a.index - b.index).map(({ event }) => event);
  // The page answers an empty list as "no tracking records found", but only the 404 says the number is unknown.
  if (!events.length) throw new NoHistoryError(CARRIER);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    provider_code: latest.provider_code!,
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}

/** One lookup: the page's request. HTTP 200 is a shipment, 404 the not-found reply; anything else is an error. */
async function readXpCourier(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${ORIGIN}/api/track?identifier=${encodeURIComponent(number)}`, {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', Referer: `${ORIGIN}/track?identifier=${encodeURIComponent(number)}`,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 422, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  // The API allows 30 lookups a minute.
  if (response.status === 429) throw new RateLimitedError(CARRIER);
  if (response.status === 404 && /^\s*\{\s*"error"\s*:\s*"not_found"\s*\}\s*$/.test(body)) return parseXpCourierReply(body);
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseXpCourierReply(body);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class XpCourierTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeXpCourierNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readXpCourier(number,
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
  const tracker = new XpCourierTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
