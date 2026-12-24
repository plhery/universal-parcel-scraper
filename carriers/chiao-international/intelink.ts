/**
 * The public tracking of the Intelink (英特灵) OMS platform, which Chinese forwarders run their orders on. A tenant's
 * tracking page, `mms.intelink.net.cn/oms/#/logisticsTracking?companyId=<id>` or its own page, posts
 * `{company, language, trackNoList}` to `POST /ord/order/guest/pod`, with no cookie, login or CAPTCHA (the platform's
 * CAPTCHA guards its sign-in only). The reply is `{code, msg, data}`: `code` "0" with one record per number asked.
 * A number the tenant does not hold gets a record of `{trackNo, msg}` alone, `msg` 暂无轨迹更新或错误单号. A held one
 * names its numbers (`trackNo`, `jobno`, `refno`, `referenceno`), its latest status (`lastPodStatusCode`,
 * `lastPodDatetime`), its destination (`destName`, `destCode`) and its rows in `podList` (`podDatetime`,
 * `podStatusRemark`, `podStatName`). The platform writes times as epoch milliseconds.
 */
import { accepted, recognizeFromLookup, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { epochMillisTime } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { INTELINK_WAY_BACK } from './status.js';

/** One forwarder on the platform: its company id, the host its own page asks, and its status codes. */
export interface IntelinkTenant {
  carrier: string;
  provider: string;
  /** The host whose `/ord/order/guest/pod` the tenant's page asks, such as `https://mms.intelink.net.cn`. */
  origin: string;
  company: number;
  /** The tenant's status codes, from the platform's guest status list for its company. */
  statusMap: CarrierStatusMap;
}

// One order's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_RECORDS = 20;
const MAX_ROWS = 300;
// The page splits its box on commas and line breaks; one number here, of five to forty letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// The platform's answer for a number its tenant does not hold.
const NO_ORDER = '暂无轨迹更新或错误单号';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const NUMBER_FIELDS = ['trackNo', 'jobno', 'refno', 'referenceno'] as const;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');

/** A number the platform can be asked for, upper case and without spaces. */
export function normalizeIntelinkNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are five to forty letters, digits and hyphens`);
  return number;
}

/** The page's request body for one number. */
export function intelinkBody(tenant: IntelinkTenant, number: string): string {
  return JSON.stringify({ company: tenant.company, language: 'zh-CN', trackNoList: [number] });
}

function stageOf(tenant: IntelinkTenant, code: string, description: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = code ? tenant.statusMap.stage(code, description) : undefined;
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

function instant(value: unknown, provider: string): string {
  const parsed = epochMillisTime(value);
  if (!parsed?.iso) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  return parsed.iso;
}

/**
 * The reply for one number. Only an accepted query whose record for the number is the platform's bare no-order
 * answer is not found. The record read is the one whose waybill, tracking, transfer or reference number is the
 * whole number asked; anything else is indeterminate.
 */
export function parseIntelink(payload: unknown, raw: string, tenant: IntelinkTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeIntelinkNumber(raw, provider);
  if (!isRecord(payload) || (typeof payload.code !== 'string' && typeof payload.code !== 'number')) {
    throw new SchemaError(provider, `${provider} returned an invalid reply`);
  }
  if (String(payload.code) !== '0') throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  if (!Array.isArray(payload.data) || payload.data.length > MAX_RECORDS) throw new SchemaError(provider, `${provider} returned invalid records`);
  const records = payload.data.map((record) => {
    if (!isRecord(record)) throw new SchemaError(provider, `${provider} returned an invalid record`);
    return record;
  });
  const own = records.filter((record) => NUMBER_FIELDS.some((key) => normalizeTrackingNumber(text(record[key], 80)) === number));
  if (own.length !== 1) throw new IndeterminateError(provider, `${provider} did not answer with the number asked`);
  const record = own[0]!;
  // The bare answer holds the number and the platform's message, and nothing of an order.
  if (record.podList === undefined && record.jobno === undefined && text(record.msg, 80) === NO_ORDER) {
    throw new NotFoundError(provider, `${provider} has no order under this number`);
  }
  if (typeof record.msg === 'string' && record.msg.trim() && record.podList === undefined) {
    throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  }
  const rows = record.podList ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned invalid rows`);
  const seen = new Set<string>();
  const events = rows.flatMap((row, index) => {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid row`);
    const description = text(row.podStatusRemark, 500);
    if (!description) return [];
    const time = instant(row.podDatetime, provider);
    const code = text(row.podStatusCode, 16).toUpperCase();
    const location = text(row.podStatName, 120);
    const key = JSON.stringify([time, code, description, location]);
    if (seen.has(key)) return [];
    seen.add(key);
    const event: CarrierEvent = { time, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...stageOf(tenant, code, description), ...(INTELINK_WAY_BACK.has(code) ? { return_state: 'under_way' as const } : {}) };
    return [{ event, index }];
  // Newest first; rows at the same instant keep the reply's order.
  }).sort((left, right) => right.event.time!.localeCompare(left.event.time!) || left.index - right.index)
    .map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(provider, `${provider} lists the order without a history`, { reason: 'listed' });
  const lead = leadingScan(events, tenant.statusMap);
  // The record's latest status names its stage when the rows give none.
  const lastCode = text(record.lastPodStatusCode, 16).toUpperCase();
  const recordStage = lastCode ? tenant.statusMap.stage(lastCode, '') : undefined;
  const stage = (lead?.stage ?? recordStage) as Stage | undefined;
  const source = lead?.stage ? lead.stage_source! : 'carrier_map';
  const latest = events[0]!;
  const destination = text(record.destCode, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    ...relayedFields(events, stage),
    events,
  };
}

/** The platform's lookup for one tenant. */
export class IntelinkTracker {
  constructor(private readonly tenant: IntelinkTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  normalize(raw: string): string {
    return normalizeIntelinkNumber(raw, this.tenant.provider);
  }

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { provider, origin } = this.tenant;
    const { response, bytes } = await fetchBounded(`${origin}/ord/order/guest/pod`, { method: 'POST', signal, body: intelinkBody(this.tenant, number),
      headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) } },
    { provider, fetcher: this.options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 405, 410] });
    const body = decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '').trim();
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
    // An unknown number is HTTP 200 too; anything else is a moved route.
    if (response.status !== 200) throw new TransportError(provider, `${provider} tracking lookup is unavailable`, { status: response.status });
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch (cause) {
      throw new SchemaError(provider, `${provider} returned a reply that is not JSON`, { cause });
    }
    return parseIntelink(payload, number, this.tenant);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = this.normalize(raw);
    // A request that fails to reach the platform, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }

  recognize(raw: string, context?: TrackingContext) {
    return recognizeFromLookup(() => this.fetch(raw, context), () => accepted(() => this.normalize(raw)));
  }
}
