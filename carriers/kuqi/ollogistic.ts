/**
 * The ollogistic.com forwarder platform's guest tracker. A tenant's page, `<tenant>.ollogistic.com/tracking`,
 * reads the tenant's branch id from the platform's API (`/api/Client/GetSysInfoByDomainPrefixAsync`, which
 * also names the firm), then posts the numbers as a JSON array to
 * `business.logistic.mobi/api/WayBillTrackInfo/GetTracksNoAuthAsync?branchId=<id>`. The reply's `code` 200
 * lists one row per number: `returnStatus` -1 ("单号不存在") for a number the tenant does not hold, else
 * the waybill, its state and its `details`.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { namedPartner } from '../../core/catalog/partners.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { countryCode } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

export const OLLOGISTIC_API = 'https://business.logistic.mobi/api/WayBillTrackInfo/GetTracksNoAuthAsync';

export interface OllogisticTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The tenant's page host, `<prefix>.ollogistic.com`. */
  readonly host: string;
  /** The tenant's branch id on the platform, as its tenant lookup gives it. */
  readonly branchId: number;
  /** A row's stage from its text, or null when neither the tenant's map nor the shared rules know it. */
  readonly stage: (description: string) => ClassifiedWording | null;
  readonly statusMap: CarrierStatusMap;
}

export interface OllogisticOptions { fetcher?: typeof fetch; userAgent?: string }

// A waybill's reply is a few kilobytes.
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
// An order, waybill or transfer number: 4 to 40 letters, digits, hyphens and underscores, with a digit.
const NUMBER = /^(?=[A-Z_-]*\d)[A-Z0-9_-]{4,40}$/;
// "2026-02-07 11:25:33" or "2026-02-07T11:25:33", seconds optional, a fraction and an offset kept when given.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?(Z|[+-]\d{2}:\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/**
 * The waybill's state as the tracker's page sorts it: `wayBillStatus` 1 and 2 in the warehouse, 3 to 5 in
 * transit, 6 signed for; without one, `preWayBillStateType` 1 pre-recorded, 2 in the warehouse, 3 returned
 * and 4 voided. A voided waybill gets no stage.
 */
export function ollogisticState(wayBillStatus: unknown, preWayBillStateType: unknown): Stage | undefined {
  const status = typeof wayBillStatus === 'number' ? wayBillStatus : 0;
  const pre = typeof preWayBillStateType === 'number' ? preWayBillStateType : 0;
  if (status === 1 || status === 2) return 'accepted';
  if (status >= 3 && status <= 5) return 'in_transit';
  if (status === 6) return 'delivered';
  if (pre === 2 && status <= 0) return 'accepted';
  if (pre === 3) return 'returned';
  if (pre === 4) return undefined;
  return 'registered';
}

function squeeze(value: string): string {
  return value.toUpperCase().replace(/\s+/gu, '');
}

/** An order, waybill or transfer number on an ollogistic tracker, upper case and without spaces. */
export function normalizeOllogisticNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are 4 to 40 letters, digits, hyphens and underscores`);
  return number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A row's time: an instant when the reply gives its offset, else the wall clock of the place that wrote it. */
function rowTime(value: unknown, provider: string): { time: string } | { local_time: string } {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute) {
    throw new SchemaError(provider, `${provider} returned an invalid row time`);
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  return { time: new Date(`${wall}${match[7]}`).toISOString().replace('.000Z', 'Z') };
}

/**
 * The reply for one number. A row names the waybill by its order (`preBillCode`), waybill
 * (`waybillCode`) and transfer (`tranBillCode`) numbers, its state (`wayBillStatus`,
 * `preWayBillStateType`) and its `details`, each a time (`createTime`), words and a place. Rows are
 * staged by the tenant's wording, then by the waybill's state when none is read; a signed-for or
 * returned state is kept over a row's wording. The courier, the signer and the pickup point are the ones a
 * row's sentence names. The transfer number is the delivery partner's when the destination's carrier
 * (`destCarrier`) issues such numbers and works in `destCountry`.
 */
export function parseOllogisticReply(body: string, raw: string, tenant: OllogisticTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeOllogisticNumber(raw, provider);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(provider, `${provider} refused the lookup`);
  if (!Array.isArray(payload.data) || payload.data.length > 50) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  const rows = payload.data.filter(isRecord).map((row) => ({
    row, numbers: [row.preBillCode, row.waybillCode, row.tranBillCode].map((value) => squeeze(text(value, 64))),
  })).filter(({ numbers }) => numbers.includes(number));
  if (!rows.length) throw new IndeterminateError(provider, `${provider} answered for another number`);
  const held = rows.find(({ row }) => row.returnStatus !== -1);
  if (!held) throw new NotFoundError(provider);
  const { row: waybill, numbers } = held;
  const details = waybill.details ?? [];
  if (!Array.isArray(details) || details.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);

  const seen = new Set<string>();
  const timed: { at: string; event: CarrierEvent }[] = [];
  for (const detail of details) {
    if (!isRecord(detail)) throw new SchemaError(provider, `${provider} returned an invalid row`);
    const when = rowTime(detail.createTime, provider);
    const description = text(detail.description, 300);
    const location = text(detail.location, 120);
    if (!description) continue;
    const at = 'time' in when ? when.time : when.local_time;
    const key = JSON.stringify([at, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = tenant.stage(description);
    timed.push({ at, event: { ...when, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) } });
  }
  const state = ollogisticState(waybill.wayBillStatus, waybill.preWayBillStateType);
  if (!timed.length) throw new NoHistoryError(provider);

  // Rows come in either order; the newest leads.
  const events = timed.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, tenant.statusMap);
  const fromRows = lead?.stage as Stage | undefined;
  const terminal = state === 'delivered' || state === 'returned';
  const stage = terminal ? state : fromRows ?? state;
  const source = !terminal && fromRows ? lead!.stage_source ?? 'carrier_map' : 'carrier_map';
  const delivered = stage === 'delivered' && fromRows === 'delivered' ? lead : undefined;
  const id = numbers[1] || numbers[0]!;
  const transfer = numbers[2]!;
  const destination = countryCode(text(waybill.destCountry, 80));
  const partner = transfer && transfer !== number ? namedPartner(tenant.carrier, text(waybill.destCarrier, 80), '', transfer, destination ?? '') : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(delivered?.time ? { delivered_at: delivered.time } : {}),
    ...(id && id !== number && NUMBER.test(id) ? { canonical_tracking_number: id } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(partner ? { delivery_carrier: partner, delivery_tracking_number: transfer } : {}),
    ...relayedFields(events, stage),
    events,
  };
}

/** One lookup on the platform's API for the tenant's branch. */
export async function readOllogistic(number: string, tenant: OllogisticTenant, options: OllogisticOptions,
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { provider, host, branchId } = tenant;
  const { response, bytes } = await fetchBounded(`${OLLOGISTIC_API}?branchId=${branchId}`, {
    method: 'POST', signal, body: JSON.stringify([number]),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json',
      'User-Agent': userAgentOf(options.userAgent), 'X-Requested-With': 'XMLHttpRequest', 'X-Tenant-Domain': host,
      Referer: `https://${host}/`, Origin: `https://${host}` },
  }, { provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs, redirect: 'manual',
    allowHttpStatuses: [301, 302, 303, 307, 308, 400, 404, 405, 410, 411] });
  // Anything but HTTP 200 is a moved route or a request the server now refuses.
  if (response.status !== 200) throw new TransportError(provider, `${provider} tracking lookup is unavailable`, { status: response.status });
  return parseOllogisticReply(decodeText(bytes, 'utf-8'), number, tenant);
}

/**
 * A tenant whose own wordings have not been seen: a row takes the shared wording rules, and a row
 * they do not read has no stage.
 */
export function ollogisticPlainTenant(carrier: string, provider: string, host: string, branchId: number): OllogisticTenant {
  return {
    carrier, provider, host, branchId,
    stage: (description) => {
      const worded = classifyWording(description, 'in_transit');
      return worded.source === 'none' ? null : worded;
    },
    statusMap: { stage: () => undefined, gaps: [] },
  };
}

class Tracker {
  constructor(private readonly tenant: OllogisticTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readOllogistic(number, this.tenant, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeOllogisticNumber(raw, this.tenant.provider);
    // A lookup that fails to reach the server, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** A tenant's adapter: its tracker's lookup, and recognition from it. */
export function ollogisticAdapter(tenant: OllogisticTenant): AdapterFactory {
  return (environment) => {
    const tracker = new Tracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeOllogisticNumber(number, tenant.provider))),
    };
  };
}
