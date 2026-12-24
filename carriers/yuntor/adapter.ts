/**
 * Yuntor's (芸拓国际物流) tracking page, `track.yuntuoex.cn`, posts the numbers as JSON, `{numbers}`, to its own
 * `/api/track`. The reply, `{results, at}`, gives one result per number: `state` FOUND with the shipment's `status`
 * code, its `latest` wording and time, its `destination` and its `events` newest first (`time`, `text`, `textEn`,
 * `status`), or NOT_FOUND, FORMAT for a number it does not take, or BUSY when the lookup did not complete. HTTP 429 is
 * the page's "too many searches".
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { chineseCountryCode } from '../linhan/countries.js';
import { statusMap } from './status.js';

const CARRIER = 'yuntor';
const PROVIDER = 'Yuntor Logistics';
const ORIGIN = 'https://track.yuntuoex.cn';
const LOOKUP = `${ORIGIN}/api/track`;
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page's own rule: the line haulier's BUF waybills, and Yuntor's YT numbers, twelve digits or fifteen letters and
// digits without look-alikes.
const NUMBER = /^(?:BUF[A-Z0-9]{6,30}|YT\d{12}|YT[23456789ABCDEFGHJKNPQRSTUVXYZ]{15})$/;
// An instant that states its offset, as the server writes it.
const STATED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
// A time without a zone: kept as a wall clock.
const WALL = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A Yuntor number as the page takes it: width-folded, upper case and without spaces. */
export function normalizeYuntorNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are BUF waybills or YT numbers`);
  return number;
}

/** A row's time: an instant when it states its offset, or else its wall clock; none when it has neither. */
function rowClock(...values: unknown[]): Pick<CarrierEvent, 'time' | 'local_time'> | undefined {
  for (const value of values) {
    const raw = text(value, 40);
    // The server's own offset is kept; its fraction of a second is cut to milliseconds.
    if (STATED.test(raw) && Number.isFinite(Date.parse(raw))) return { time: raw.replace(/(\.\d{3})\d+/u, '$1') };
    const match = WALL.exec(raw);
    if (!match) continue;
    const [, year, month, day, hour, minute, second = '00'] = match;
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
    if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)
      || date.getUTCHours() !== Number(hour) || date.getUTCMinutes() !== Number(minute) || Number(second) > 59) continue;
    return { local_time: `${year}-${pad(month!)}-${pad(day!)}T${pad(hour!)}:${minute}:${pad(second)}` };
  }
  return undefined;
}

/**
 * The reply for one number. Only its result with `state` NOT_FOUND is not found; FORMAT is a number Yuntor does not
 * take and BUSY a lookup that did not complete. Each row keeps its Chinese wording (its English one when that is all
 * it has), its time, and its status code, staged by Yuntor's map and otherwise by the shared wording rules. The
 * shipment's own status code leads its stage.
 */
export function parseYuntorReply(body: string, raw: string): CarrierResult {
  const number = normalizeYuntorNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || !Array.isArray(payload.results)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  const named = payload.results.filter((entry) => isRecord(entry) && text(entry.no, 64).toUpperCase() === number);
  if (named.length !== 1) throw new SchemaError(CARRIER, `${PROVIDER} returned no result for the number`);
  const result = named[0] as Record<string, unknown>;
  if (result.state === 'NOT_FOUND') throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
  if (result.state === 'FORMAT') throw new InvalidInputError(CARRIER, `${PROVIDER} does not take this number`);
  if (result.state === 'BUSY') throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  if (result.state !== 'FOUND') throw new SchemaError(CARRIER, `${PROVIDER} returned an unknown result state`);
  if (result.events != null && (!Array.isArray(result.events) || result.events.length > MAX_ROWS)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of (result.events as unknown[] | undefined) ?? []) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const description = text(row.text, 500) || text(row.textEn, 500);
    if (!description) continue;
    const clock = rowClock(row.time, row.timeText);
    if (!clock) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
    const code = text(row.status, 40);
    const key = JSON.stringify([clock, description, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = statusMap.stage(code || null, description);
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    events.push({ ...clock, description, ...(code ? { provider_code: code } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the shipment without a history`, { reason: 'listed' });
  // Newest first, as the page lists them; a wall clock is compared as if it were UTC.
  const order = (event: CarrierEvent) => Date.parse(event.time ?? `${event.local_time!}Z`);
  events.sort((a, b) => order(b) - order(a));
  const latest = events[0]!;
  const code = text(result.status, 40);
  const shipment = statusMap.stage(code || null, text(result.statusText, 200));
  const lead = shipment ? undefined : leadingScan(events, statusMap);
  const stage = (shipment ?? lead?.stage) as Stage | undefined;
  const destination = text(result.destination, 120);
  const country = chineseCountryCode(destination);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: shipment ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : destination ? { receiver_address: destination } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readYuntor(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: JSON.stringify({ numbers: [number] }),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: ORIGIN, Referer: `${ORIGIN}/`,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status === 429) throw new RateLimitedError(CARRIER);
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseYuntorReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class YuntorTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYuntorNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readYuntor(number,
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
  const tracker = new YuntorTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYuntorNumber(number))),
  };
};
