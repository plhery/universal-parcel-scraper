/**
 * YUNTISOFT's forwarder system, which forwarders run on `<tenant>.ytdns.net`, some on port 5656. A tenant's guest
 * page, `/member/ViewTracking.aspx`, asks `/AjaxHandler/AjaxHandler.ashx?action=getTrack&no=<number>` on the same
 * host, with no cookie, token or CAPTCHA. The reply, `{IsSuccess, Data, Message, Code}`, lists the waybill in
 * `Data[0]`: its numbers (`ReferenceNO`, `TrackingNumber`, `OrderNO`), its `Status` and its rows (`TrackList`, each
 * `DateTime`, `Activity` and `Location`). A number the tenant does not hold comes back with `Status` "运单不存在"
 * and no rows.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { chineseCountryCode } from '../linhan/countries.js';

export interface YuntisoftTenant {
  /** The catalog id. */
  readonly carrier: string;
  /** The name errors and telemetry give. */
  readonly provider: string;
  /** The tenant's host, `<tenant>.ytdns.net` with its port when it has one. */
  readonly host: string;
}

// A waybill's reply is a few kilobytes.
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
const HOST = /^[a-z0-9-]{2,40}\.ytdns\.net(?::\d{2,5})?$/;
// The page sends what is typed: a waybill, reference or order number, taken here as 5 to 40 letters, digits and
// hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or dots and one-digit fields, as the page reads it; seconds optional.
const CLOCK = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
const NOT_FOUND = '运单不存在';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// No tenant's own wordings have been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A number on a YUNTISOFT tracker, upper case and without spaces. */
export function normalizeYuntisoftNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** The route a tenant's page asks for one number. */
export function yuntisoftLookupUrl(tenant: YuntisoftTenant, number: string): string {
  if (!HOST.test(tenant.host)) throw new TypeError(`Invalid YUNTISOFT host ${tenant.host}`);
  return `http://${tenant.host}/AjaxHandler/AjaxHandler.ashx?${new URLSearchParams({ action: 'getTrack', no: number })}`;
}

/** A row's wall clock. The system writes no zone, and no tenant's rows have been seen to tell their clock. */
function wallClock(value: unknown, provider: string): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(provider, `${provider} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. `IsSuccess` false, or no waybill in `Data`, is the system's own failure; a waybill
 * that does not carry the number asked is refused. The rows are read as the tenant's page reads them: newest first,
 * each kept on its wall clock and staged by the shared wording rules. The courier, the signer and the pickup point
 * are the ones a row's sentence names.
 */
export function parseYuntisoftReply(body: string, raw: string, tenant: YuntisoftTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeYuntisoftNumber(raw, provider);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
    throw new SchemaError(provider, `${provider} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.IsSuccess !== 'boolean') throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (!payload.IsSuccess) throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  if (!Array.isArray(payload.Data) || payload.Data.length > 50) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (!payload.Data.length) throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  const waybill: unknown = payload.Data[0];
  if (!isRecord(waybill)) throw new SchemaError(provider, `${provider} returned an invalid waybill`);
  const numbers = [waybill.ReferenceNO, waybill.TrackingNumber, waybill.OrderNO].map((value) => squeeze(text(value, 64)));
  if (!numbers.includes(number)) throw new IndeterminateError(provider, `${provider} answered for another number`);
  const list: unknown = waybill.TrackList ?? [];
  if (!Array.isArray(list) || list.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);
  if (text(waybill.Status, 60) === NOT_FOUND) {
    if (list.length) throw new SchemaError(provider, `${provider} returned rows for a number it does not know`);
    throw new NotFoundError(provider, `${provider} has no waybill under this number`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of list as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid row`);
    const local = wallClock(row.DateTime, provider);
    const description = text(row.Activity, 500);
    const location = text(row.Location, 120);
    if (!description) continue;
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(provider);
  // The system lists the newest row first; the page turns a list that comes oldest first around, and so does this.
  if (events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const destination = chineseCountryCode(text(waybill.Country, 80));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...relayedFields(events, stage),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
export async function readYuntisoft(number: string, tenant: YuntisoftTenant, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(yuntisoftLookupUrl(tenant, number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(options.userAgent),
      Referer: `http://${tenant.host}/member/ViewTracking.aspx` },
  }, { provider: tenant.provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(tenant.provider, `${tenant.provider} answered with a browser check`);
    }
    throw new TransportError(tenant.provider, `${tenant.provider} tracking lookup is unavailable`, { status: response.status });
  }
  return parseYuntisoftReply(decodeText(bytes, 'utf-8'), number, tenant);
}

/** A tenant's tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class YuntisoftTracker {
  constructor(private readonly tenant: YuntisoftTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYuntisoftNumber(raw, this.tenant.provider);
    const read = (signal: AbortSignal, timeoutMs: number) => readYuntisoft(number, this.tenant,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** A tenant's adapter: its tracker's lookup, and recognition from it. */
export function yuntisoftAdapter(tenant: YuntisoftTenant): AdapterFactory {
  return (environment) => {
    const tracker = new YuntisoftTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeYuntisoftNumber(number, tenant.provider))),
    };
  };
}
