/**
 * The order tracking reader of the OpenCart stores that Chinese consolidation forwarders run on the jiyun.info
 * template. For each number searched the tracking page loads a JSON route, whose reply, `{result, telephone, data}`,
 * lists the parcel's rows (`date`, `time`, `order_status`, `location`, sometimes a delivery photo in `pod`, and
 * `unix_time`). A number the store does not hold leaves `data` empty. Each store is a tenant with its own route.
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

/** One store: its carrier id, its name, the lookup route the number is appended to, and the page that asks it. */
export interface OrderTrackingTenant {
  carrier: string;
  provider: string;
  lookup: string;
  page: string;
}

// A parcel's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends what is typed. Taken here as one number of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// OpenCart's Chinese date, "2026-11-30" or with slashes, or its British one, "30/11/2026".
const ISO_DATE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;
const UK_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|sucuri/i;
// No store's own wording has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A store's number, upper case and without spaces. */
export function orderTrackingNumber(tenant: OrderTrackingTenant, raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(tenant.carrier, `${tenant.provider} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock from its date and time. The store writes no zone. */
function wallClock(tenant: OrderTrackingTenant, dateValue: unknown, timeValue: unknown): string {
  const iso = ISO_DATE.exec(text(dateValue, 20));
  const uk = iso ? null : UK_DATE.exec(text(dateValue, 20));
  const clock = TIME.exec(text(timeValue, 20));
  const [year, month, day] = iso ? [iso[1]!, iso[2]!, iso[3]!] : uk ? [uk[3]!, uk[2]!, uk[1]!] : [];
  if (!year || !clock) throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid row time`);
  const [hour, minute, second] = [Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0)];
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), hour, minute, second));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid row time`);
  }
  return `${year}-${pad(month!)}-${pad(day!)}T${pad(clock[1]!)}:${clock[2]}:${clock[3] ?? '00'}`;
}

/**
 * The reply for one number. An empty `data` is a number the store does not hold. The rows are read as the page reads
 * them: each kept on its wall clock with its place and wording, and staged by the shared wording rules. The reply's
 * telephone and delivery photo are not kept.
 */
export function parseOrderTrackingReply(tenant: OrderTrackingTenant, body: string, raw: string): CarrierResult {
  orderTrackingNumber(tenant, raw);
  const { carrier, provider } = tenant;
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(carrier, `${provider} answered with a browser check`);
    throw new SchemaError(carrier, `${provider} returned a reply that is not its tracking JSON`);
  }
  // The page walks `data` by index, as a list or as an object keyed 0, 1, …
  const data = isRecord(payload) ? payload.data : undefined;
  const rows: unknown[] | undefined = Array.isArray(data) ? data
    : isRecord(data) && Object.keys(data).every((key, index) => key === String(index)) ? Object.values(data) : undefined;
  if (!rows || rows.length > MAX_ROWS) throw new SchemaError(carrier, `${provider} returned an invalid reply`);
  if (!rows.length) throw new NotFoundError(carrier, `${provider} has no parcel under this number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(carrier, `${provider} returned an invalid row`);
    const local = wallClock(tenant, row.date, row.time);
    const description = text(row.order_status, 500);
    const location = text(row.location, 160);
    if (!description) continue;
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(carrier);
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
async function readOrderTracking(tenant: OrderTrackingTenant, number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { carrier, provider } = tenant;
  // OpenCart words the rows in the store language, which no cookie names here: Chinese, the store's own, as the page opens.
  const { response, bytes } = await fetchBounded(`${tenant.lookup}${encodeURIComponent(number)}`, {
    signal, headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Accept-Language': 'zh-CN,zh;q=0.9',
      'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(options.userAgent), Referer: tenant.page },
  }, { provider: carrier, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(carrier, `${provider} answered with a browser check`);
    }
    throw new TransportError(carrier, `${provider} tracking lookup is unavailable`, { status: response.status });
  }
  return parseOrderTrackingReply(tenant, decodeText(bytes, 'utf-8'), number);
}

/** A store's tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class OrderTrackingTracker {
  constructor(private readonly tenant: OrderTrackingTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = orderTrackingNumber(this.tenant, raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readOrderTracking(this.tenant, number,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** A store's adapter, with the steps `direct` and `retry`. */
export function orderTrackingAdapter(tenant: OrderTrackingTenant): AdapterFactory {
  return (environment) => {
    const tracker = new OrderTrackingTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => orderTrackingNumber(tenant, number))),
    };
  };
}
