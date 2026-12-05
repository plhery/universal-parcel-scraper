/**
 * Jinlian International Logistics' tracking page, jlfba.com/track, asks its own site's `POST /api/tracking` with
 * `{serviceOrderNumbers: [...]}`, with no key, cookie or CAPTCHA. The reply is `{code: 0, data: [...]}`: a waybill
 * the firm holds is a row with its numbers, its status code and its `trajectory`, each row a time, a place, the
 * wording and a milestone code; a number it holds nothing under leaves `data` empty.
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

const CARRIER = 'jinlian-international';
const PROVIDER = 'Jinlian International Logistics';
const SITE = 'https://www.jlfba.com';
export const LOOKUP = `${SITE}/api/tracking`;
// A waybill's rows are a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page splits its box on commas, spaces and line breaks and sends up to 20 numbers. Taken here as 4 to 40
// letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
// The page reads a row's time with `new Date(...)`: a date and a clock, with or without an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|acw_sc__v2|aliyun_waf|waf\.tencent/i;

interface Entry { readonly code: string; readonly wording: string; readonly stage?: string }
const STAGES: ReadonlyMap<string, Stage> = new Map((statuses.entries as readonly Entry[])
  .filter((entry) => entry.stage).map((entry) => [entry.code, entry.stage as Stage]));
// The page's label for a status code, for a waybill listed without rows.
const LABELS: ReadonlyMap<string, string> = new Map((statuses.entries as readonly Entry[]).map((entry) => [entry.code, entry.wording]));
// The page's short forms of the waybill's status codes.
const SHORT: Readonly<Record<string, string>> = { NO: 'NOT_ONLINE', NT: 'TRANSIT', CC: 'DELIVERY_ACCEPTED', AC: 'CUSTOMS_EXCEPTION',
  AD: 'DELIVERY_EXCEPTION', AF: 'ONLINE' };
const statusCode = (code: string) => SHORT[code] ?? code;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(statusCode(code)) : undefined),
  gaps: [],
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const key = (value: unknown) => text(value, 64).toUpperCase().replace(/\s+/gu, '');

/** A Jinlian waybill number, upper case and without spaces. */
export function normalizeJinlianNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock, and its instant when the reply states an offset. */
function rowClock(value: unknown): { local: string; time?: string } {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (year < 2001 || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day || parsed.getUTCHours() !== hour
    || parsed.getUTCMinutes() !== minute || second > 59) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  const local = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  const zone = match[7];
  if (!zone) return { local };
  const offset = zone === 'Z' ? '+00:00' : `${zone.slice(0, 3)}:${zone.slice(-2)}`;
  return { local, time: `${local}${offset}` };
}

/** The reply's row for the number asked: its waybill number, or the customer's order number. */
function waybillRow(body: string, number: string): Record<string, unknown> {
  const reply = body.replace(/^\uFEFF/u, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 0) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const rows = payload.data;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid waybill list`);
  if (!rows.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no waybill under this number`);
  const row = (rows as unknown[]).find((candidate) => isRecord(candidate)
    && (key(candidate.serviceOrderNumber) === number || key(candidate.customerOrderNumber) === number));
  if (!isRecord(row)) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);
  return row;
}

/** A row's stage from its milestone code, else the shared wording rules. */
function rowStage(code: string, wording: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = code ? STAGES.get(code) : undefined;
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  const worded = wording ? classifyWording(wording, 'in_transit') : undefined;
  return worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {};
}

/**
 * The waybill, read as the tracking page reads it: its rows newest first, each with its time, place and wording,
 * and its status from the waybill's status code, else from the newest staged row.
 */
export function parseJinlianReply(body: string, raw: string): CarrierResult {
  const number = normalizeJinlianNumber(raw);
  const row = waybillRow(body, number);
  const trajectory = row.trajectory ?? [];
  if (!Array.isArray(trajectory) || trajectory.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const item of trajectory as unknown[]) {
    if (!isRecord(item)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history row`);
    const description = text(item.content, 500);
    // A row without a time or wording is a milestone not reached yet.
    if (!description || !text(item.time, 40)) continue;
    const clock = rowClock(item.time);
    const location = text(item.location, 200);
    const id = JSON.stringify([clock.local, location, description]);
    if (seen.has(id)) continue;
    seen.add(id);
    events.push({ local_time: clock.local, ...(clock.time ? { time: clock.time } : {}), ...(location ? { location } : {}), description,
      ...rowStage(text(item.orderStatus, 64), description) });
  }
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const code = statusCode(text(row.latestTrajectoryStatus, 64) || text(row.orderStatus, 64));
  const mapped = code ? STAGES.get(code) : undefined;
  const lead = leadingScan(events, statusMap);
  const stage = mapped ?? lead?.stage as Stage | undefined;
  const latest = events[0];
  if (!latest && !stage) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the waybill without a history`, { reason: 'listed' });
  const country = text((isRecord(row.destinationCountryInfo) ? row.destinationCountryInfo.countryCode : undefined), 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: mapped ? 'carrier_map' : lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest?.description ?? LABELS.get(code) ?? code,
    last_update: latest?.time ?? null,
    ...(latest ? { last_update_local: latest.local_time! } : {}),
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}

interface Options { fetcher?: typeof fetch; userAgent?: string }

/** One lookup as the page makes it; only HTTP 200 is an answer. */
async function readJinlian(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, { method: 'POST', signal,
    body: JSON.stringify({ serviceOrderNumbers: [number] }),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: SITE,
      Referer: `${SITE}/track?orderNum=${encodeURIComponent(number)}`, 'User-Agent': userAgentOf(options.userAgent) } },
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
  return parseJinlianReply(body, number);
}

/** The tracker: one lookup, and one more when the first fails to reach the site or hangs. */
export class JinlianTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeJinlianNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readJinlian(number,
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
  const tracker = new JinlianTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeJinlianNumber(number))),
  };
};
