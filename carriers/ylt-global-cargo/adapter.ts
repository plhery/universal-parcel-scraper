/**
 * YLT Global Cargo's site links its customers' web client, web.gosun2.com, a 运力引擎 (gosun2) deployment whose tools
 * menu links YLT's own site. Its track query asks `POST /tms-app/order/tracks` with `{orderCodes: [...]}`, with no
 * key, cookie or CAPTCHA. The reply lists each number asked: `result: true` with its `tracks`, each a time, a step and
 * a wording, or `result: false` with the reason, "订单不存在" (the order does not exist) for a number it holds
 * nothing under.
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
import statuses from './statuses.json' with { type: 'json' };

const CARRIER = 'ylt-global-cargo';
const PROVIDER = 'YLT Global Cargo';
const SITE = 'https://web.gosun2.com';
export const LOOKUP = `${SITE}/tms-app/order/tracks`;
// An order's tracks are a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The query takes one number per line. Taken here as 4 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
// The page prints a track's time as the reply gives it: a date, with or without a clock.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?)?$/;
const MISSING = /^订单不存在[。.!！]?$/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|acw_sc__v2|aliyun_waf|waf\.tencent/i;
interface Entry { readonly wording: string; readonly stage?: string }
// The firm's wordings the track query itself reads; other tracks take the shared wording rules.
const WORDINGS: readonly (readonly [string, Stage])[] = (statuses.entries as readonly Entry[])
  .filter((entry) => entry.stage).map((entry) => [entry.wording, entry.stage as Stage]);
const firmStage = (description: string) => WORDINGS.find(([wording]) => description.includes(wording))?.[1];
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A YLT order number, upper case and without spaces. */
export function normalizeYltNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** A track's wall clock, or its day when the track gives no time. The reply writes no zone. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid track time`);
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (year < 2001 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid track time`);
  }
  const dayText = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}`;
  return match[4] === undefined ? dayText : `${dayText}T${pad(match[4])}:${match[5]}:${match[6] ?? '00'}`;
}

/** The reply's entry for the number asked. */
function orderEntry(body: string, number: string): Record<string, unknown> {
  const reply = body.replace(/^\uFEFF/u, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const entries = payload.data;
  if (!Array.isArray(entries) || entries.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid order list`);
  const entry = (entries as unknown[]).find((candidate) => isRecord(candidate)
    && text(candidate.orderCode, 64).toUpperCase().replace(/\s+/gu, '') === number);
  if (!isRecord(entry)) throw new IndeterminateError(CARRIER, `${PROVIDER} did not answer for this number`);
  if (entry.result === false) {
    if (MISSING.test(text(entry.msg, 80))) throw new NotFoundError(CARRIER, `${PROVIDER} has no order under this number`);
    throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  }
  if (entry.result !== true) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid order`);
  return entry;
}

/**
 * The order, read as the track query reads it: its tracks newest first, each a wall clock and a wording staged by the
 * firm's delivery wording, else the shared wording rules. An order the system holds without tracks has no history yet.
 */
export function parseYltReply(body: string, raw: string): CarrierResult {
  const entry = orderEntry(body, normalizeYltNumber(raw));
  const tracks = entry.tracks ?? [];
  if (!Array.isArray(tracks) || tracks.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const track of tracks as unknown[]) {
    if (!isRecord(track)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history row`);
    const description = text(track.orderDesc, 500);
    if (!description || !text(track.createdTime, 40)) continue;
    const localTime = wallClock(track.createdTime);
    const key = JSON.stringify([localTime, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const firm = firmStage(description);
    const worded = firm ? undefined : classifyWording(description, 'in_transit');
    events.push({ local_time: localTime, description,
      ...(firm ? { stage: firm, stage_source: 'carrier_map' as const } : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const latest = events[0];
  if (!latest) throw new NoHistoryError(CARRIER, `${PROVIDER} holds the order without a history`, { reason: 'listed' });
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

/** One lookup as the track query makes it; only HTTP 200 is an answer. */
async function readYlt(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, { method: 'POST', signal, body: JSON.stringify({ orderCodes: [number] }),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=UTF-8', Origin: SITE, Referer: `${SITE}/`,
      'User-Agent': userAgentOf(options.userAgent) } },
  { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (response.status === 429) {
    throw new RateLimitedError(CARRIER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }));
  }
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseYltReply(body, number);
}

/** The tracker: one lookup, and one more when the first fails to reach the site or hangs. */
export class YltTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYltNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readYlt(number,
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
  const tracker = new YltTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYltNumber(number))),
  };
};
