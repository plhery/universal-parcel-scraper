/**
 * Quanjing Supply Chain's tracking page, logistics.zjquanjing.com/client/#/track, which its site links, asks
 * `POST /api/client/order/GetOrderTrack` with `{code}`, with no key, cookie or CAPTCHA. The reply is `{code, message,
 * data}`: a waybill the firm holds is `code` 0 and its rows in `data`, each a time and a wording; a number it holds
 * nothing under is `code` 1002 and "单号不存在" (the number does not exist). The same code carries the page's
 * other refusals, which are read as unfinished lookups.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'quanjing-supply-chain';
const PROVIDER = 'Quanjing Supply Chain';
const SITE = 'https://logistics.zjquanjing.com';
export const LOOKUP = `${SITE}/api/client/order/GetOrderTrack`;
const PAGE = `${SITE}/client/`;
// A waybill's rows are a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The lookup refuses fewer than 8 characters. Taken here as 8 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{8,40}$/;
// The page prints a row's time as the reply gives it: a date, with or without a clock.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?)?$/;
const MISSING = /^单号不存在[。.!！]?$/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A Quanjing waybill number, upper case and without spaces. */
export function normalizeQuanjingNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 8 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock, or its day when the row gives no time. The reply writes no zone. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (year < 2001 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  const dayText = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}`;
  return match[4] === undefined ? dayText : `${dayText}T${pad(match[4])}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number, read as the tracking page reads it: its rows newest first, each a wall clock and a
 * wording staged by the shared wording rules. A waybill the firm holds without rows has no history yet.
 */
export function parseQuanjingReply(body: string): CarrierResult {
  const reply = body.replace(/^\uFEFF/u, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code === 1002 && MISSING.test(text(payload.message, 80))) throw new NotFoundError(CARRIER, `${PROVIDER} has no waybill under this number`);
  if (payload.code !== 0) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const rows = payload.data;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history row`);
    const description = text(row.info, 500);
    if (!description || !text(row.date, 40)) continue;
    const localTime = wallClock(row.date);
    const key = JSON.stringify([localTime, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: localTime, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const latest = events[0];
  if (!latest) throw new NoHistoryError(CARRIER, `${PROVIDER} holds the waybill without a history`, { reason: 'listed' });
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}

interface Options { fetcher?: typeof fetch; userAgent?: string }

/** One lookup as the page makes it; only HTTP 200 is an answer. */
async function readQuanjing(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, { method: 'POST', signal, body: JSON.stringify({ code: number }),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=UTF-8', Origin: SITE, Referer: PAGE,
      'User-Agent': userAgentOf(options.userAgent) } },
  { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (response.status === 429) {
    throw new RateLimitedError(CARRIER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }));
  }
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseQuanjingReply(body);
}

/** The tracker: one lookup, and one more when the first fails to reach the site or hangs. */
export class QuanjingTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeQuanjingNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readQuanjing(number,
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
  const tracker = new QuanjingTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeQuanjingNumber(number))),
  };
};
