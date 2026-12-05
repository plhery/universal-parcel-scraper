/**
 * The public tracker on i-eparcel.com, the site of the Shenzhen cross-border forwarder Citiparcel (诚邮达) and its
 * warehousing arm i-eparcel (爱派仓配). The site's tracking box sends the typed number as
 * `GET /prod-api/api/aiProvides/getTrackByTrackNoNumberList?clientCode=CYD-FY065&waybillStr=<number>`, the client
 * code the page ships to every visitor, with no cookie or login. The reply is `{msg, code, data}`: `code` 200 with one
 * record per number asked, each with its own `code`, 200 when found and 0 when not, or `code` 500 and a message when
 * the query is refused. A found record names the number (`searchNumber`), its waybill, customer and transfer numbers,
 * `destination`, and its rows in `trackInfoList` (`info`, `content`, `location`, `trackDateUtc8`).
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
import { isoTime } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

const CARRIER = 'citiparcel';
const PROVIDER = 'Citiparcel';
// The site's certificate has lapsed; its page and lookup answer over plain HTTP.
const ORIGIN = 'http://i-eparcel.com';
export const CITIPARCEL_LOOKUP = `${ORIGIN}/prod-api/api/aiProvides/getTrackByTrackNoNumberList`;
// The client code the tracking box sends with every lookup; the tracker refuses a query without one it knows.
const CLIENT_CODE = 'CYD-FY065';
const MAX_BYTES = 512 * 1024;
const MAX_RECORDS = 20;
const MAX_ROWS = 300;
// One number, of 5 to 40 letters, digits and hyphens with a digit; the box would take several separated by commas.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/;
// Every row time is named for UTC+8, the clock of the firm's system in Shenzhen.
const ZONE = 'UTC+8';
const REDIRECTS = [301, 302, 303, 307, 308];
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// The tracker gives no status codes: rows take the shared wording rules.
const NO_CODES: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const sameNumber = (value: unknown) => text(value, 80).toUpperCase().replace(/\s+/gu, '');

/** A Citiparcel number, upper case and without spaces. */
export function normalizeCitiparcelNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** The lookup the tracking box sends for one number. */
export function citiparcelUrl(number: string): string {
  return `${CITIPARCEL_LOOKUP}?${new URLSearchParams({ clientCode: CLIENT_CODE, waybillStr: number })}`;
}

/** A row's instant on the UTC+8 clock its field names, written as the page prints it. */
function timeOf(value: unknown): string {
  const written = text(value, 40);
  const parsed = CLOCK.test(written) ? isoTime(written.replace(' ', 'T'), ZONE) : null;
  if (!parsed?.iso) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  return parsed.iso;
}

/**
 * The reply for one number. Only an accepted query whose record for the number has `code` 0 is not found; a refused
 * query is indeterminate. The record must name the number asked.
 */
export function parseCitiparcelReply(body: string, raw: string): CarrierResult {
  const number = normalizeCitiparcelNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(CARRIER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(payload.data) || payload.data.length > MAX_RECORDS || !payload.data.every(isRecord)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  const named = payload.data.filter((record) => sameNumber(record.searchNumber) === number);
  if (named.length !== 1) throw new IndeterminateError(CARRIER, `${PROVIDER} did not answer for the number asked`);
  const record = named[0]!;
  if (record.code === 0) throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
  if (record.code !== 200) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid record`);
  if (record.trackInfoList != null && !Array.isArray(record.trackInfoList)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  const rows = Array.isArray(record.trackInfoList) ? record.trackInfoList : [];
  if (rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many rows`);

  const read: Array<{ event: CarrierEvent; key: number }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    // The page prints a row's `content` after its `info`.
    const info = text(row.info, 300);
    const content = text(row.content, 300);
    const description = [info, content !== info ? content : ''].filter(Boolean).join(' ');
    if (!description) continue;
    const time = timeOf(row.trackDateUtc8);
    const location = text(row.location, 160);
    const identity = JSON.stringify([time, description, location]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const worded = classifyWording(description, 'in_transit');
    read.push({ key: Date.parse(time), event: { time, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!read.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the shipment without a history`, { reason: 'listed' });
  // Newest first; rows of one moment keep the reply's order.
  const events = read.map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => b.key - a.key || a.index - b.index).map((entry) => entry.event);
  const latest = events[0]!;
  const lead = leadingScan(events, NO_CODES);
  const stage = lead?.stage as Stage | undefined;
  const destination = text(record.destination, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    events,
  };
}

/** One lookup: the box's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readCitiparcel(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(citiparcelUrl(number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', Referer: `${ORIGIN}/`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 400, 401, 403, 404, 405, 410, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (response.status !== 200) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseCitiparcelReply(body, number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class CitiparcelTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCitiparcelNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readCitiparcel(number,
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
  const tracker = new CitiparcelTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeCitiparcelNumber(number))),
  };
};
