/**
 * Youyiex's (邮易保税) tracking site, `track.youyiex.com`, takes numbers on its home page and opens
 * `information.html?waybills=<n>`, which asks `intl.youyiex.com/prod-api/api/queryTrack` with `waybillNo=<n>`. The
 * reply lists one row list per number asked, oldest row first, each row `{traceNo, opTime, opDesc, opOrgCity}`. A
 * number the firm does not hold comes back as one row with no time, "订单格式有误或当前邮件暂无轨迹信息！". Both
 * hosts serve plain HTTP only.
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

const CARRIER = 'youyiex';
const PROVIDER = 'Youyiex';
const LOOKUP = 'http://intl.youyiex.com/prod-api/api/queryTrack';
const PAGE = 'http://track.youyiex.com/information.html?waybills=';
// A parcel's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends what is typed, one number per line. Taken here as one number of 5 to 40 letters, digits and
// hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T"; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
const NO_RECORD = /订单格式有误|暂无轨迹信息/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A Youyiex number, upper case and without spaces. */
export function normalizeYouyiexNumber(raw: string): string {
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
 * The reply for one number. No row list, or the system's single timeless "no track" row, is a number the firm does
 * not hold. Rows must name the number asked; they are read as the page reads them, each on its wall clock with its
 * text and city, and staged by the shared wording rules.
 */
export function parseYouyiexReply(body: string, raw: string): CarrierResult {
  const number = normalizeYouyiexNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(payload.data) || payload.data.length > 1) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  const rows: unknown = payload.data[0] ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!rows.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
  if (rows.some((row) => text(row.traceNo, 64).toUpperCase().replace(/\s+/gu, '') !== number)) {
    throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);
  }
  if (!rows.length || (rows.length === 1 && rows[0]!.opTime == null && NO_RECORD.test(text(rows[0]!.opDesc, 200)))) {
    throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    const local = wallClock(row.opTime);
    const description = text(row.opDesc, 500);
    if (!description) continue;
    const location = text(row.opOrgCity, 120);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER);
  // The page shows the last row as the latest: rows come oldest first and are turned around.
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
async function readYouyiex(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: new URLSearchParams({ waybillNo: number }).toString(),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': userAgentOf(options.userAgent), Referer: `${PAGE}${encodeURIComponent(number)}` },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseYouyiexReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class YouyiexTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYouyiexNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readYouyiex(number,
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
  const tracker = new YouyiexTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYouyiexNumber(number))),
  };
};
