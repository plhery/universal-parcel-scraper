/**
 * Suzhen Technology's (速臻科技) tracking page, `www.szkj18.com/hwc_track.php`, posts the numbers typed back to itself
 * with `act=sreach` and `info_type=0`, its 物流跟踪 tab. The reply is `{error, msg, html}`: `html` holds a group of
 * rows per waybill found, each row `{nums, waybill, dates, content}`. A number it holds no route under comes back with
 * `error` 1 and no group. The site serves plain HTTP only.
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
import { clean, textFromHtml } from '../../core/transport/text.js';

const CARRIER = 'szkj';
const PROVIDER = 'Suzhen Technology';
const LOOKUP = 'http://www.szkj18.com/hwc_track.php';
// A waybill's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_GROUPS = 20;
const MAX_ROWS = 300;
// The page posts one number per line. Taken here as one number of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T", seconds optional; or a day alone.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const pad = (value: string) => value.padStart(2, '0');
const compact = (value: unknown) => text(value, 64).toUpperCase().replace(/\s+/gu, '');
// The page walks `html` and each group with for…in, so either may come as a list or as an object of rows.
const entries = (value: unknown): unknown[] | null => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : null);

/** A Suzhen Technology number, upper case and without spaces. */
export function normalizeSzkjNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock, or its day when the row gives no time. The system writes no zone. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  const dayText = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}`;
  return match[4] === undefined ? dayText : `${dayText}T${pad(match[4])}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. `error` 1 with no group is a number the firm holds no route under. Only the group whose
 * waybill or reference number is the one asked is read; a reply without it is refused. Its rows are read as the page
 * reads them, each with its time and text, newest first, and staged by the shared wording rules.
 */
export function parseSzkjReply(body: string, raw: string): CarrierResult {
  const number = normalizeSzkjNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.error !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  const { error, msg, html } = payload;
  if (error === 1 && !msg && !html) throw new NotFoundError(CARRIER, `${PROVIDER} has no route under this number`);
  if (error !== 0) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const groups = entries(html)?.map(entries);
  if (!groups || !groups.length || groups.length > MAX_GROUPS || groups.some((group) => !group || group.length > MAX_ROWS || !group.every(isRecord))) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  const rows = (groups as Record<string, unknown>[][])
    .find((group) => group.some((row) => compact(row.nums) === number || compact(row.waybill) === number));
  if (!rows) throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    const local = wallClock(row.dates);
    const description = typeof row.content === 'string' ? textFromHtml(row.content, 500) : '';
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the waybill without a history`, { reason: 'listed' });
  // The page shows the rows in the order they come; a list that comes oldest first is turned around.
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
async function readSzkj(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: new URLSearchParams({ act: 'sreach', info: number, info_type: '0' }).toString(),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(options.userAgent), Referer: LOOKUP },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseSzkjReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class SzkjTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSzkjNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readSzkj(number,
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
  const tracker = new SzkjTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSzkjNumber(number))),
  };
};
