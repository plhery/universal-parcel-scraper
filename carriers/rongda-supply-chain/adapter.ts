/**
 * Rongda Supply Chain's (荣达（义乌）供应链管理有限公司) tracking page, `www.rongdasupply.com.cn/query.html`, asks its
 * own `do-query.php?id=<n>`. The reply, `{status, info, data}`, carries for a known shipment `data.shipment`:
 * `{shipment_id, status, carrier_code, tracking_number, traces}`, whose traces are `{time, info, location}` with the
 * time in Unix seconds. A number it holds nothing under comes back as status 0 with 找不到运单 and no data.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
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

const CARRIER = 'rongda-supply-chain';
const PROVIDER = 'Rongda Supply Chain';
const LOOKUP = 'https://www.rongdasupply.com.cn/do-query.php';
const PAGE = 'https://www.rongdasupply.com.cn/query.html';
// A shipment's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends one number as typed. Taken here as 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const NOT_FOUND = /^找不到运单/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// The shipment's status, as the page names it: 已下单, 已收货, 转运中, 已签收, 退件 and 已取消. It stages the parcel
// only when no trace's wording does.
const SHIPMENT_STAGES: Readonly<Record<string, Stage>> = {
  ready: 'registered', picked: 'accepted', in_transit: 'in_transit', delivered: 'delivered', returned: 'returned', cancelled: 'exception',
};
// No wording of the firm's own has been seen: traces take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const compact = (value: unknown) => text(value, 64).toUpperCase().replace(/\s+/gu, '');

/** A Rongda number, upper case and without spaces. */
export function normalizeRongdaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A trace's instant, from the Unix seconds the reply gives. */
function traceTime(value: unknown): string {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' && /^\d{9,11}$/.test(value.trim()) ? Number(value) : Number.NaN;
  // From 2001 to 2100: anything else is no time the page could show.
  if (!Number.isInteger(seconds) || seconds < 978_307_200 || seconds > 4_102_444_800) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid trace time`);
  }
  return new Date(seconds * 1000).toISOString();
}

/**
 * The reply for one number. Status 0 with 找不到运单 is a number the firm holds nothing under; any other refusal is an
 * unfinished lookup. Only a shipment whose own or onward number is the one asked is read. Its traces are read newest
 * first, each with its text and place, and staged by the shared wording rules; the shipment's status stages the parcel
 * when no trace does. The onward carrier and its number are kept. A shipment with no trace yet is listed without a
 * history.
 */
export function parseRongdaReply(body: string, raw: string): CarrierResult {
  const number = normalizeRongdaNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || !('status' in payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.status !== 1 && payload.status !== '1') {
    if (NOT_FOUND.test(text(payload.info, 200))) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
    throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  }
  const shipment = isRecord(payload.data) ? payload.data.shipment : undefined;
  if (!isRecord(shipment)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (![shipment.shipment_id, shipment.tracking_number].some((value) => compact(value) === number)) {
    throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);
  }
  const rows = shipment.traces ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid shipment`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid trace`);
    const time = traceTime(row.time);
    const description = text(row.info, 500);
    if (!description) continue;
    const location = text(row.location, 200);
    const key = JSON.stringify([time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ time, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the parcel without a history`, { reason: 'listed' });
  events.sort((a, b) => b.time!.localeCompare(a.time!));
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  // The page compares the status with a trailing space for 已签收; the reply's own spacing is not kept.
  const code = text(shipment.status, 40).toLowerCase();
  const stage = (lead?.stage as Stage | undefined) ?? (Object.hasOwn(SHIPMENT_STAGES, code) ? SHIPMENT_STAGES[code] : undefined);
  const onward = compact(shipment.tracking_number);
  const partner = carrierIdFromName(text(shipment.carrier_code, 60));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...(onward && onward !== number && /^[A-Z0-9]{4,40}$/.test(onward) ? { delivery_tracking_number: onward } : {}),
    ...(partner && partner !== CARRIER ? { delivery_carrier: partner } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readRongda(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${LOOKUP}?id=${encodeURIComponent(number)}`, {
    signal, headers: { Accept: '*/*', 'User-Agent': userAgentOf(options.userAgent), Referer: PAGE },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseRongdaReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class RongdaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeRongdaNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readRongda(number,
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
  const tracker = new RongdaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeRongdaNumber(number))),
  };
};
