import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { isRecord } from '../../core/types.js';
import { lqfastWording } from '../anjiexin56/lqfast.js';

// Lanqiao's tracking platform (蓝桥, 1008656.com), where Chinese road freight firms on its TMS get a
// tracking page under a numeric company id. A firm's site links its page; the page looks the number up
// on load with one empty POST, and the lookup and its reply are the same for every firm.

/** The platform's page, which takes the company id and the number in its address. */
export const LANQIAO_PAGE = 'https://www.1008656.com/index.aspx';
/** The clock of the firms on the platform, which work in China. */
export const LANQIAO_PAGE_ZONE = 'Asia/Shanghai';
// A waybill's reply is a few hundred bytes.
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
const DEFAULT_BUDGET_MS = 20_000;
// Digits alone: the platform matches the number against a whole-number column and answers letters with a database error.
const NUMBER = /^\d{5,18}$/;
// A refusal, written as a script literal rather than JSON: {status:1,msg:'…'}.
const REFUSAL = /^\{\s*status\s*:\s*(\d{1,4})\s*,\s*msg\s*:\s*'([^']{0,500})'/;
// The platform's answer for a number the firm holds no waybill under, naming the number.
const NOT_FOUND = /^当前查询的单号[：:]\s*([0-9A-Za-z]{1,40})\s*不存在[!！]?$/u;
// A row's date as the platform writes it, 2023/11/4, perhaps with a clock after it.
const BILL_DATE = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|captcha|滑块|安全威胁|Access denied|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const REDIRECTS = [301, 302, 303, 307, 308];

export interface LanqiaoPageTenant {
  /** The catalog id. */
  readonly carrier: string;
  /** The name errors and telemetry give. */
  readonly provider: string;
  /** The firm's company id on the platform, from the link on its site. */
  readonly companyId: string;
  /** A row's stage from its wording, or null to leave it open. */
  readonly stage: (wording: string) => ClassifiedWording | null;
  /** The firm's status map, which passes over the rows it lists without a stage. */
  readonly statusMap: CarrierStatusMap;
}

/** A waybill number the platform can look up, without spaces or hyphens. */
export function normalizeLanqiaoPageNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} waybill numbers are five to eighteen digits`);
  return number;
}

/** The firm's tracking page for one number, which looks it up on load. */
export function lanqiaoPageUrl(companyId: string, number: string): string {
  return `${LANQIAO_PAGE}?${new URLSearchParams({ id: companyId, keyword: number })}`;
}

/** The lookup that page sends for one number under the firm's company id. */
export function lanqiaoPageLookupUrl(companyId: string, number: string): string {
  return `${LANQIAO_PAGE}?${new URLSearchParams({ do: 'waybill', id: companyId, keyword: number })}`;
}

const pad = (value: string) => value.padStart(2, '0');

/** A row's day, or its wall clock to the second when the row gives one; a date the calendar has not is a changed reply. */
function rowClock(value: unknown, provider: string): { local: string; timed: boolean } {
  const match = typeof value === 'string' ? BILL_DATE.exec(value.trim()) : null;
  if (!match) throw new SchemaError(provider, `${provider} returned a row without a readable date`);
  const [, year, month, day, hour, minute, second] = match;
  const date = `${year}-${pad(month!)}-${pad(day!)}`;
  const local = hour === undefined ? date : `${date}T${pad(hour)}:${minute}:${second ?? '00'}`;
  // Read in UTC only to check the calendar digits: a date that does not read back unchanged is not one.
  const probe = hour === undefined ? `${date}T00:00:00` : local;
  const parsed = isoTime(probe, 'UTC');
  if (!parsed || parsed.iso.slice(0, 19) !== probe) throw new SchemaError(provider, `${provider} returned an invalid scan date`);
  return { local, timed: hour !== undefined };
}

/** The reply as a record: JSON for a waybill, a script literal for a refusal. */
function payloadOf(body: string, number: string, provider: string): Record<string, unknown> {
  const text = body.replace(/^\uFEFF/, '').trim();
  const refusal = REFUSAL.exec(text);
  let payload: unknown;
  if (refusal) payload = { status: Number(refusal[1]), msg: refusal[2] };
  else {
    try {
      payload = JSON.parse(text);
    } catch (cause) {
      if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a verification page`, { cause });
      throw new SchemaError(provider, `${provider} returned a reply that is not its tracking result`, { cause });
    }
  }
  if (!isRecord(payload)) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (typeof payload.status === 'number' && payload.status > 0) {
    const message = typeof payload.msg === 'string' ? clean(payload.msg, 200) : '';
    const missing = NOT_FOUND.exec(message);
    if (missing && normalizeTrackingNumber(missing[1]!) === number) throw new NotFoundError(provider, `${provider} has no waybill under this number`);
    // A notice about another number, or any other refusal, such as a database error, settles nothing.
    throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  }
  return payload;
}

/**
 * Reads the platform's reply for one number under a firm's company id. A waybill's reply is
 * `{"track":[{billdate, content}, …]}`, oldest first, each row dated by its day; a number the firm
 * holds no waybill under gets `{status:1,msg:'当前查询的单号：…不存在!'}`, naming it. A waybill's reply
 * does not repeat the number. The truck the platform may add (`Table1`) is not read. The contacts,
 * signers and plates a row may name are cut from its wording by the shared Lanqiao wording reader;
 * the driver of the round and who signed are read from the whole row.
 */
export function parseLanqiaoPage(body: string, raw: string, tenant: LanqiaoPageTenant, readAt = Date.now()): CarrierResult {
  const { provider } = tenant;
  const number = normalizeLanqiaoPageNumber(raw, provider);
  const payload = payloadOf(body, number, provider);
  const rows = payload.track;
  if (!Array.isArray(rows)) throw new SchemaError(provider, `${provider} returned a reply without its tracking rows`);
  if (rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an oversized history`);
  const seen = new Set<string>();
  const scans: { day: string; index: number; event: CarrierEvent }[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const [index, row] of rows.entries()) {
    if (!isRecord(row) || (row.content !== null && row.content !== undefined && typeof row.content !== 'string')) {
      throw new SchemaError(provider, `${provider} returned an invalid row`);
    }
    const { local, timed } = rowClock(row.billdate, provider);
    const sentence = typeof row.content === 'string' ? row.content.slice(0, 2000) : '';
    const { description, location } = lqfastWording(sentence);
    if (!description) continue;
    const key = JSON.stringify([local, location, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const time = timed ? isoTime(local, LANQIAO_PAGE_ZONE) : null;
    const staged = tenant.stage(description);
    const event: CarrierEvent = {
      ...(time && time.timestamp <= readAt + CLOCK_SKEW_MS ? { time: time.iso, time_zone: LANQIAO_PAGE_ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    sentences.set(event, sentence);
    scans.push({ day: local.slice(0, 10), index, event });
  }
  if (!scans.length) throw new NoHistoryError(provider, `${provider} lists the waybill without a row`, { reason: 'listed' });
  // Newest day first; rows of one day keep the reply's order, reversed.
  const events = scans.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.index - a.index)).map(({ event }) => event);
  const latest = events[0]!;
  const staged = leadingScan(events, tenant.statusMap);
  const stage = staged?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}

export class LanqiaoPageTracker {
  constructor(
    private readonly tenant: LanqiaoPageTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {},
  ) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { provider, companyId } = this.tenant;
    // An empty POST, as the page sends it: no session, cookie or account.
    const { response, bytes } = await fetchBounded(lanqiaoPageLookupUrl(companyId, number), { method: 'POST', body: '', signal, headers: {
      Accept: '*/*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
      Origin: 'https://www.1008656.com', Referer: lanqiaoPageUrl(companyId, number), 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider, fetcher: this.options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 418, 429, 500, 502, 503] });
    if (response.status === 429) throw new RateLimitedError(provider, retryAfterMs(response.headers.get('retry-after')));
    const body = decodeText(bytes);
    if (response.status !== 200) {
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a verification page`);
      // An unknown number is HTTP 200 too; a redirect or a missing page is a moved route.
      throw new TransportError(provider, `${provider} tracking is unavailable`, { status: response.status });
    }
    return parseLanqiaoPage(body, number, this.tenant, Date.now());
  }

  fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeLanqiaoPageNumber(raw, this.tenant.provider);
    // A read that fails to reach the platform, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** The adapter of a firm on the platform. */
export function lanqiaoPageAdapter(tenant: LanqiaoPageTenant): AdapterFactory {
  return (environment) => {
    const tracker = new LanqiaoPageTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
    };
  };
}
