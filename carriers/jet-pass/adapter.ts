/**
 * Jet Pass's parcel tracking page, `www.jet-pass-logistics.com/cservices/tracking?num=<n>`, is a 朗信互联 集运 site.
 * On load it asks `/cservices/ordertrack?num=<n>` on the same host, whose reply lists the parcel's rows newest first,
 * each `{time, location, enlocation}`: `location` is the Chinese progress text, often with its place, and
 * `enlocation` its English one, when there is one. A number the firm does not hold comes back as one row,
 * "抱歉暂无查询记录", stamped with the time of the visit.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'jet-pass';
const PROVIDER = 'Jet Pass';
const LOOKUP = 'https://www.jet-pass-logistics.com/cservices/ordertrack?num=';
const PAGE = 'https://www.jet-pass-logistics.com/cservices/tracking?num=';
// A parcel's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends what is typed. Taken here as one number of 5 to 40 letters, digits and hyphens with a digit; the
// lookup answers an empty number with another parcel's rows, so it is never asked one.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T"; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
const NO_RECORD = '抱歉暂无查询记录';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A Jet Pass number, upper case and without spaces. */
export function normalizeJetPassNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The system writes no zone. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. An empty list, or the system's single "no record" row, is a number the firm does not
 * hold. Other rows are read as the page reads them: each kept on its wall clock with its Chinese text, or its English
 * one when there is no Chinese, and staged by the shared wording rules.
 */
export function parseJetPassReply(body: string, raw: string): CarrierResult {
  normalizeJetPassNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!Array.isArray(payload) || payload.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!payload.length || (payload.length === 1 && isRecord(payload[0]) && text(payload[0].location, 100) === NO_RECORD)) {
    throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of payload as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(row.time);
    const description = text(row.location, 500) || text(row.enlocation, 500);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER);
  // The page lists rows newest first; a list that comes oldest first is turned around.
  if (events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readJetPass(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${LOOKUP}${encodeURIComponent(number)}`, {
    signal, headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest',
      'User-Agent': userAgentOf(options.userAgent), Referer: `${PAGE}${encodeURIComponent(number)}` },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseJetPassReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class JetPassTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeJetPassNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readJetPass(number,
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
  const tracker = new JetPassTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeJetPassNumber(number))),
  };
};
