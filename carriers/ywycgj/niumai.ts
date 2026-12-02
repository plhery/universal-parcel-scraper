/**
 * The guest tracker of Niumai's (牛迈网络) 国际快递助手 order system, which forwarders run on their own servers: the
 * firm's `track.html` reads its API base (`apiBase`) from `app/common/config.js` and asks `<apiBase>traces/<number>`,
 * which takes a waybill, internal, transfer or reference number. The page sends a bearer token from the browser's
 * storage, which the API does not check. The reply, `{code, message, data}`, gives the waybill with its numbers, its
 * status and its rows, `traces` of `{happened_at, place, detail}`. Code 101 (对象不存在) is a number the firm does not
 * hold.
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

export interface NiumaiTenant {
  /** The catalog id. */
  readonly carrier: string;
  /** The name errors and telemetry give. */
  readonly provider: string;
  /** The firm's tracking page, which the lookup names as its referrer. */
  readonly page: string;
  /** The API base the page's `config.js` gives as `apiBase`, ending in `/api/`. */
  readonly api: string;
}

// A waybill's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
const API = /^https?:\/\/[a-z0-9.-]+(?::\d{2,5})?\/api\/$/;
// The page sends what is typed: taken here as one number of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// A row's time: an instant with its offset, or a wall clock without one.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// The waybill's own status, as the page names it: 已送达, 扣关, 地址错误, 快件丢失, 退件 and 其它异常. It stages the
// parcel only when no row's wording does.
const STATUS_STAGES: Readonly<Record<number, Stage>> = { 6: 'delivered', 9: 'customs', 10: 'exception', 11: 'exception', 12: 'returned', 13: 'exception' };
// No firm's own wordings have been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const pad = (value: string) => value.padStart(2, '0');
const compact = (value: unknown) => text(value, 64).toUpperCase().replace(/\s+/gu, '');

/** A number on a Niumai tracker, upper case and without spaces. */
export function normalizeNiumaiNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** The request a firm's page makes for one number. */
export function niumaiLookupUrl(tenant: NiumaiTenant, number: string): string {
  if (!API.test(tenant.api)) throw new TypeError(`Invalid Niumai tenant ${tenant.carrier}`);
  return `${tenant.api}traces/${encodeURIComponent(number)}`;
}

/** A row's time: the instant it states, or its wall clock when it states no offset. */
function rowTime(value: unknown, provider: string): Pick<CarrierEvent, 'time' | 'local_time'> {
  const raw = text(value, 40);
  if (INSTANT.test(raw)) {
    const instant = new Date(raw);
    if (Number.isNaN(instant.getTime())) throw new SchemaError(provider, `${provider} returned an invalid row time`);
    return { time: instant.toISOString() };
  }
  const match = CLOCK.exec(raw);
  if (!match) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(provider, `${provider} returned an invalid row time`);
  }
  return { local_time: `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}` };
}

/**
 * The reply for one number. Code 101 is a number the firm does not hold; any other code but 0 is an unfinished lookup.
 * The waybill must carry the number asked among its numbers. Its rows are read as the page reads them, newest first,
 * each with its text and place, and staged by the shared wording rules; the waybill's delivered, customs, returned or
 * exception status stages the parcel when no row does. A waybill with no row yet is listed without a history.
 */
export function parseNiumaiReply(body: string, raw: string, tenant: NiumaiTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeNiumaiNumber(raw, provider);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
    throw new SchemaError(provider, `${provider} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (payload.code === 101) throw new NotFoundError(provider, `${provider} has no waybill under this number`);
  if (payload.code !== 0) throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  const waybill = payload.data;
  if (!isRecord(waybill)) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  // The lookup takes any of the waybill's numbers, some under names the page never shows: the waybill must carry the
  // number asked in one of its fields.
  if (!Object.values(waybill).some((value) => compact(value) === number)) throw new SchemaError(provider, `${provider} answered for another number`);
  const rows = waybill.traces ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid row`);
    const when = rowTime(row.happened_at, provider);
    const description = text(row.detail, 500);
    if (!description) continue;
    const location = text(row.place, 200);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(provider, `${provider} lists the waybill without a history`, { reason: 'listed' });
  // The page shows the rows in the order they come; a list that comes oldest first is turned around.
  const at = (event: CarrierEvent) => event.time ?? event.local_time ?? '';
  if (events.length > 1 && at(events[0]!) < at(events.at(-1)!)) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = (lead?.stage as Stage | undefined) ?? (typeof waybill.status === 'number' ? STATUS_STAGES[waybill.status] : undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readNiumai(tenant: NiumaiTenant, number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { provider } = tenant;
  const { response, bytes } = await fetchBounded(niumaiLookupUrl(tenant, number), {
    signal, headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'User-Agent': userAgentOf(options.userAgent), Referer: tenant.page },
  }, { provider: tenant.carrier, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(provider, `${provider} answered with a browser check`);
    }
    throw new TransportError(provider, `${provider} tracking lookup is unavailable`, { status: response.status });
  }
  return parseNiumaiReply(decodeText(bytes, 'utf-8'), number, tenant);
}

/** A firm's tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class NiumaiTracker {
  constructor(private readonly tenant: NiumaiTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeNiumaiNumber(raw, this.tenant.provider);
    const read = (signal: AbortSignal, timeoutMs: number) => readNiumai(this.tenant, number,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** The adapter of a firm on Niumai's order system. */
export const niumaiAdapter = (tenant: NiumaiTenant): AdapterFactory => (environment) => {
  const tracker = new NiumaiTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeNiumaiNumber(number, tenant.provider))),
  };
};
