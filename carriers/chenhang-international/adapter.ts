/**
 * Chenhang International's site sends its Tracking button to the i-oms (哲盟) tracking page,
 * `www.i-oms.cn/#/ImplantOrdertracking?companyNo=CHYT`, whose script posts one form to
 * `www.i-oms.cn/oms-web/batchTimeTracking/1.0`: `head`, the page's fixed client header, and `body`, the number with the
 * firm's code CHYT. No session, token or CAPTCHA. The reply is `{result_code, message, body}`: `result_code` 0 with
 * the orders in `body` (`orderNo`, `refNo`, `waybillNo`, `transNo`, `receiverCountry` and the rows in `datas`), 0 with
 * no `body` for a number it has no order under, and another code for a refused request.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { statusMap } from './status.js';

const CARRIER = 'chenhang-international';
const PROVIDER = 'Chenhang International';
const COMPANY = 'CHYT';
export const CHENHANG_LOOKUP = 'https://www.i-oms.cn/oms-web/batchTimeTracking/1.0';
const PAGE = `https://www.i-oms.cn/#/ImplantOrdertracking?to=one&options=0&companyNo=${COMPANY}`;
// The page's own client header, the same for every visitor.
const HEAD = JSON.stringify({ appid: 'LeonPC', device_id: 'Leon', command: 'batchTimeTracking', version: '1.0', token: null, sign: '', encrypt_type: 0 });
const MAX_BYTES = 512 * 1024;
const MAX_ORDERS = 20;
const MAX_ROWS = 300;
// One number of 5 to 40 letters, digits and hyphens with a digit; the page sends what is typed.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const WALL = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required|acw_sc__v2|aliyun_waf|_waf_/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const sameNumber = (value: unknown) => text(value, 80).toUpperCase().replace(/\s+/gu, '');

/** A Chenhang International number, upper case and without spaces. */
export function normalizeChenhangNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/**
 * A row's clock and the key that orders the rows. An instant with an offset stays one; a clock without one keeps its
 * wall clock, as rows abroad can come on the destination's clock and the reply names no zone.
 */
function clockOf(value: unknown): { clock: Pick<CarrierEvent, 'time' | 'local_time'>; key: number } {
  const written = text(value, 40);
  if (INSTANT.test(written)) {
    const time = new Date(written);
    if (!Number.isNaN(time.getTime())) return { clock: { time: time.toISOString() }, key: time.getTime() };
  }
  const wall = WALL.exec(written);
  if (wall) {
    const [year, month, day, hour, minute] = [1, 2, 3, 4, 5].map((index) => Number(wall[index]));
    const second = Number(wall[6] ?? 0);
    const key = Date.UTC(year!, month! - 1, day, hour, minute, second);
    const check = new Date(key);
    if (check.getUTCFullYear() === year && check.getUTCMonth() === month! - 1 && check.getUTCDate() === day
      && check.getUTCHours() === hour && check.getUTCMinutes() === minute && second <= 59) {
      return { clock: { local_time: `${wall[1]}-${wall[2]}-${wall[3]}T${wall[4]}:${wall[5]}:${wall[6] ?? '00'}` }, key };
    }
  }
  throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
}

/**
 * The reply for one number. Only `result_code` 0 with no order is not found, the answer the page shows as 没有查询到数据;
 * any other code is an unfinished lookup. The order read is the one whose order, reference, waybill or transfer number
 * is the number asked. A row is its `status`, the wording the page shows, on its scan clock.
 */
export function parseChenhangReply(body: string, raw: string): CarrierResult {
  const number = normalizeChenhangNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.result_code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.result_code !== 0) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const orders: unknown = payload.body ?? [];
  if (!Array.isArray(orders) || orders.length > MAX_ORDERS) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid orders`);
  if (!orders.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no order under this number`);
  const order = (orders as unknown[]).find((entry) => isRecord(entry)
    && [entry.orderNo, entry.refNo, entry.waybillNo, entry.transNo].some((value) => sameNumber(value) === number));
  if (!isRecord(order)) throw new SchemaError(CARRIER, `${PROVIDER} answered with an order that is not the one asked`);
  const rows = order.datas ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);

  const read: Array<{ event: CarrierEvent; key: number }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const description = text(row.status, 1000) || text(row.trackRecord, 1000);
    if (!description) continue;
    const { clock, key } = clockOf(row.scanTime ?? row.uploadDate);
    const location = text(row.location, 200);
    const identity = JSON.stringify([key, description, location]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const mapped = statusMap.stage(null, description);
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    read.push({ key, event: { ...clock, description, ...(location ? { location } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!read.length) throw new NoHistoryError(CARRIER);
  // Newest first; rows of one moment keep the reply's order.
  const events = read.map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => b.key - a.key || a.index - b.index).map((entry) => entry.event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const destination = text(order.receiverCountry, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readChenhang(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const form = new URLSearchParams({ head: HEAD, body: JSON.stringify({ serialNumber: number, options: '0', companyNo: COMPANY,
    companyId: 0, showcode: false, optType: 'externalPage_batchTimeTracking' }) });
  const { response, bytes } = await fetchBounded(CHENHANG_LOOKUP, {
    method: 'POST', signal, body: form.toString(),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/x-www-form-urlencoded',
      Origin: 'https://www.i-oms.cn', Referer: PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseChenhangReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class ChenhangTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeChenhangNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readChenhang(number,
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
  const tracker = new ChenhangTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeChenhangNumber(number))),
  };
};
