/**
 * Aiwenqi's (爱文琪) tracking page, `track.51kdlm.com`, posts the numbers as the form field `track` to
 * `erp.51kdlm.com/open/trace.html`. The reply, `{code, message, result}`, gives one entry per number: `success` false
 * with a message, 无此单号 ("no such number") for one it does not hold, or `success` true with the delivering line's
 * name (`logisticName`), the status, the route (`from`, `to`) and the scans in `traces` (`scanDate`, `scanSite`).
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { chineseCountryCode } from '../linhan/countries.js';

const CARRIER = 'aiwenqi';
const PROVIDER = 'Aiwenqi Logistics';
const LOOKUP = 'https://erp.51kdlm.com/open/trace.html';
const PAGE = 'https://track.51kdlm.com/';
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page splits its box on commas and spaces; one number here, of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const WALL = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
const NOT_FOUND = /无此单号|無此單號/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');

/** An Aiwenqi number, upper case and without spaces. */
export function normalizeAiwenqiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A scan's wall clock. The system writes no zone. */
function wallClock(value: unknown): string {
  const match = WALL.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan time`);
  const [, year, month, day, hour, minute, second = '00'] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)
    || date.getUTCHours() !== Number(hour) || date.getUTCMinutes() !== Number(minute) || Number(second) > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan time`);
  }
  return `${year}-${pad(month!)}-${pad(day!)}T${pad(hour!)}:${minute}:${pad(second)}`;
}

/**
 * The reply for one number. Only its entry's 无此单号 is not found; any other refusal is not read as not found. Each
 * scan keeps its text and its wall clock, staged by the shared wording rules; the entry's status, when the scans
 * stage nothing, stands for the parcel's state.
 */
export function parseAiwenqiReply(body: string, raw: string): CarrierResult {
  const number = normalizeAiwenqiNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 0) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(payload.result)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  const named = payload.result.filter((entry) => isRecord(entry) && text(entry.trackNo, 64).toUpperCase().replace(/\s+/gu, '') === number);
  if (named.length !== 1) throw new SchemaError(CARRIER, `${PROVIDER} returned no result for the number`);
  const entry = named[0] as Record<string, unknown>;
  if (entry.success !== true) {
    if (entry.success === false && NOT_FOUND.test(text(entry.message, 200))) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
    throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  }
  if (entry.traces != null && (!Array.isArray(entry.traces) || entry.traces.length > MAX_ROWS)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned invalid scans`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of (entry.traces as unknown[] | undefined) ?? []) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan`);
    const description = text(row.scanSite, 500);
    if (!description) continue;
    const local = wallClock(row.scanDate);
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  const status = text(entry.status, 200);
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the parcel without a history`, { reason: 'listed' });
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const worded = lead ? undefined : status ? classifyWording(status, 'in_transit') : undefined;
  const stage = (lead?.stage ?? (worded && worded.source !== 'none' ? worded.stage : undefined)) as Stage | undefined;
  const source = lead ? lead.stage_source ?? 'carrier_map' : worded?.source;
  // The page draws the route as "<from> >>> <to>".
  const destination = chineseCountryCode(text(entry.to, 80));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && source ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readAiwenqi(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: new URLSearchParams({ track: number }).toString(),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Origin: 'https://track.51kdlm.com', Referer: PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseAiwenqiReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class AiwenqiTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAiwenqiNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readAiwenqi(number,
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
  const tracker = new AiwenqiTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAiwenqiNumber(number))),
  };
};
