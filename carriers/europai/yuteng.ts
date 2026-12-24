/**
 * The member system of 宇腾 (yutengsoft), forwarder software whose tenants each run a tracking page and an API of
 * their own. The page, `<page host>/#/tracking`, reads the API base from its `/static/config.js` (`apiUrl`) and, when
 * that file sets `closeVerification` to "/yes", posts `{order_numbers: [<numbers>], uuid: ""}` to `<api>cms/tracking`
 * with no cookie, token or slider check. The reply lists the waybills found: each with its numbers (`packno`, the
 * tenant's waybill; `supcode`, the customer's; `zycode`, the transfer numbers joined by "|"), its latest status
 * (`kdzt`), its rows (`details`, each `zztm` and `guiji`) and its pieces (`childOrder`, each with its own number and
 * rows). A number the tenant does not hold comes back as an empty list.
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

export interface YutengTenant {
  /** The catalog id. */
  readonly carrier: string;
  /** The name errors and telemetry give. */
  readonly provider: string;
  /** The tenant's tracking page, which the lookup names as its referrer. */
  readonly page: string;
  /** The API base the page's `/static/config.js` gives as `apiUrl`, ending in a slash. */
  readonly api: string;
}

// A waybill's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
const MAX_PIECES = 200;
// Some tenants' APIs are served over HTTPS on yutengsoft.cc; others answer on an address and port over plain HTTP.
const API = /^https?:\/\/[a-z0-9.-]+(?::\d{2,5})?\/$/;
// The page takes up to twenty numbers split by ";": taken here as one number of 5 to 40 letters, digits and hyphens
// with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T"; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// No tenant's own wordings have been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');
// A waybill's or piece's numbers: its own, the customer's and each transfer number.
const numbersOf = (record: Record<string, unknown>, own: string) => [record[own], record.supcode, ...text(record.zycode, 2000).split('|')]
  .map((value) => squeeze(text(value, 64))).filter(Boolean);

/** A number on a 宇腾 tracker, upper case and without spaces. */
export function normalizeYutengNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** The route a tenant's page posts its numbers to. */
export function yutengLookupUrl(tenant: YutengTenant): string {
  if (!API.test(tenant.api)) throw new TypeError(`Invalid 宇腾 API base ${tenant.api}`);
  return `${tenant.api}cms/tracking`;
}

/** A row's wall clock. The system writes no zone, and rows are written at both ends of the route. */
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

/** The rows of the waybill, or of its piece, that carries the number asked. */
function rowsFor(payload: unknown[], number: string, provider: string): unknown {
  for (const waybill of payload) {
    if (!isRecord(waybill)) throw new SchemaError(provider, `${provider} returned an invalid waybill`);
    if (numbersOf(waybill, 'packno').includes(number)) return waybill.details ?? [];
  }
  for (const waybill of payload as Record<string, unknown>[]) {
    const pieces: unknown = waybill.childOrder ?? [];
    if (!Array.isArray(pieces) || pieces.length > MAX_PIECES) throw new SchemaError(provider, `${provider} returned invalid pieces`);
    const piece: unknown = pieces.find((item) => isRecord(item) && numbersOf(item, 'childorderno').includes(number));
    if (isRecord(piece)) return piece.details ?? [];
  }
  throw new IndeterminateError(provider, `${provider} answered for another number`);
}

/**
 * The reply for one number. An error object is the system's own failure, and a lock is its check refusing the
 * lookup; an empty list is a number the tenant does not hold. The rows of the waybill whose own, customer or transfer
 * number is the number asked, or of the piece that carries it, are read as the page reads them: newest first, each
 * kept on its wall clock and staged by the shared wording rules. The courier, the
 * signer and the pickup point are the ones a row's sentence names.
 */
export function parseYutengReply(body: string, raw: string, tenant: YutengTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeYutengNumber(raw, provider);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
    throw new SchemaError(provider, `${provider} returned a reply that is not its tracking JSON`);
  }
  if (isRecord(payload) && typeof payload.code === 'number') throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  if (!Array.isArray(payload) || payload.length > 50) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (!payload.length) throw new NotFoundError(provider, `${provider} has no waybill under this number`);
  if (isRecord(payload[0]) && payload[0].lock) throw new IndeterminateError(provider, `${provider} refused the lookup`);
  const rows = rowsFor(payload, number, provider);
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid row`);
    const local = wallClock(row.zztm, provider);
    const description = text(row.guiji, 500);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(provider);
  // The page lists the newest row first, with the delivery proof beside it; a list that comes oldest first is turned around.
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
    ...relayedFields(events, stage),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
export async function readYuteng(number: string, tenant: YutengTenant, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(yutengLookupUrl(tenant), {
    method: 'POST', signal, body: JSON.stringify({ order_numbers: [number], uuid: '' }),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=UTF-8',
      'User-Agent': userAgentOf(options.userAgent), Referer: `${new URL(tenant.page).origin}/` },
  }, { provider: tenant.provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(tenant.provider, `${tenant.provider} answered with a browser check`);
    }
    throw new TransportError(tenant.provider, `${tenant.provider} tracking lookup is unavailable`, { status: response.status });
  }
  return parseYutengReply(decodeText(bytes, 'utf-8'), number, tenant);
}

/** A tenant's tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class YutengTracker {
  constructor(private readonly tenant: YutengTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYutengNumber(raw, this.tenant.provider);
    const read = (signal: AbortSignal, timeoutMs: number) => readYuteng(number, this.tenant,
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
export function yutengAdapter(tenant: YutengTenant): AdapterFactory {
  return (environment) => {
    const tracker = new YutengTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeYutengNumber(number, tenant.provider))),
    };
  };
}
