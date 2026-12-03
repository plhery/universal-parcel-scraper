/**
 * JET Global's tracking page, `jetft.com/tracking.html?order=<numbers>`, posts the numbers as `orderArr[]` with
 * `type=cn` in a multipart form to `jetft.com/getTacking`, which answers JSON only to a request that accepts it. Its
 * reply is `{code, data, msg}`: `code` 0 with one order per number found, or `code` 1 with 查询数据为空 ("the query
 * found nothing"). An order gives its `ref_no`, its rows by day in `deliveryStatus` (`create_time`, `order_state`,
 * `statusDesc`), and `sf_no` once SF Express delivers it.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { statusMap } from './status.js';

const CARRIER = 'jet-global';
const PROVIDER = 'JET Global';
const LOOKUP = 'https://www.jetft.com/getTacking';
const PAGE = 'https://www.jetft.com/tracking.html';
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page splits the address's numbers on commas; one number here, of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const DAY = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;
const CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const FULL = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const NOTHING_FOUND = /查询数据为空|查詢數據為空/;
const SF_NUMBER = /^SF\d{10,15}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const pad = (value: string | number) => String(value).padStart(2, '0');

/** A JET number, upper case and without spaces. */
export function normalizeJetGlobalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock from its day and its time, or from a time that carries its own day. The page writes no zone. */
function wallClock(day: string, time: unknown): string {
  const full = FULL.exec(text(time, 32));
  const date = full ? [full[1]!, full[2]!, full[3]!] : DAY.exec(day)?.slice(1, 4);
  const clock = full ? [full[4]!, full[5]!, full[6]] : CLOCK.exec(text(time, 32))?.slice(1, 4);
  if (!date || !clock) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  const [year, month, dayOfMonth] = date.map(Number) as [number, number, number];
  const [hour, minute, second] = [Number(clock[0]), Number(clock[1]), Number(clock[2] ?? 0)];
  const check = new Date(Date.UTC(year, month - 1, dayOfMonth, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== dayOfMonth
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  return `${year}-${pad(month)}-${pad(dayOfMonth)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** The order the reply gives for the number: the one whose `ref_no` is the number, or the only one. */
function orderFor(data: unknown[], number: string): Record<string, unknown> {
  const orders = data.filter(isRecord);
  if (orders.length !== data.length) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid order`);
  const named = orders.filter((order) => text(order.ref_no, 64).toUpperCase() === number);
  if (named.length === 1) return named[0]!;
  if (orders.length === 1 && !named.length) return orders[0]!;
  throw new SchemaError(CARRIER, `${PROVIDER} answered with orders that are not one parcel`);
}

/**
 * The reply for one number. Only `code` 1 with the page's empty-result message is not found. Each row keeps its day
 * and time as a wall clock, its description without the page's markup and its state code, staged by JET's map for the
 * states the page names and by the shared wording rules otherwise. An `sf_no` names SF Express as the delivering
 * carrier.
 */
export function parseJetGlobalReply(body: string, raw: string): CarrierResult {
  const number = normalizeJetGlobalNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 0) {
    if (payload.code === 1 && NOTHING_FOUND.test(text(payload.msg, 200))) throw new NotFoundError(CARRIER, `${PROVIDER} has no order under this number`);
    throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  }
  if (!Array.isArray(payload.data) || !payload.data.length) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  const order = orderFor(payload.data, number);
  const days = order.deliveryStatus;
  if (days != null && !isRecord(days) && !(Array.isArray(days) && !days.length)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const [day, value] of Object.entries(isRecord(days) ? days : {})) {
    const rows: unknown[] = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
    if (!Array.isArray(value) && !isRecord(value)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
    for (const row of rows) {
      if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
      if (events.length >= MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many rows`);
      const local = wallClock(day, row.create_time);
      const description = textFromHtml(row.statusDesc, 500);
      const code = text(row.order_state, 12);
      if (!description) continue;
      const key = JSON.stringify([local, description, code]);
      if (seen.has(key)) continue;
      seen.add(key);
      const mapped = statusMap.stage(code || null, description);
      const worded = mapped ? undefined : classifyWording(description, 'in_transit');
      events.push({ local_time: local, description, ...(code ? { provider_code: code } : {}),
        ...(mapped ? { stage: mapped, stage_source: 'carrier_map' }
          : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
    }
  }
  if (!events.length) throw new NoHistoryError(CARRIER);
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const sf = text(order.sf_no, 32).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(SF_NUMBER.test(sf) ? { delivery_carrier: 'sf-express', delivery_tracking_number: sf } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readJetGlobal(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const form = new FormData();
  form.append('orderArr[]', number);
  form.append('type', 'cn');
  // Without a JSON Accept header the server answers with an HTTP 500 error page.
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: form,
    headers: { Accept: 'application/json, text/plain, */*', Referer: `${PAGE}?order=${encodeURIComponent(number)}`,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseJetGlobalReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class JetGlobalTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeJetGlobalNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readJetGlobal(number,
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
  const tracker = new JetGlobalTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeJetGlobalNumber(number))),
  };
};
