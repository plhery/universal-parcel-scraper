/**
 * The guest tracker of the 跨境V5 TMS, which forwarders run on their own hosts: `<tms host>/outtrack?companyId=<id>`
 * reads its API base (`OMS_URL`) from `/static/api.config.json` and asks
 * `<OMS_URL>oms/tms/tracequery/out/list?noList=<numbers>&queryType=<kind>&companyId=<id>` with no cookie, token or
 * CAPTCHA; the `sign` header the page adds is not checked. The reply, `{result_code, message, body}`, lists in `body`
 * the waybills found, each with its numbers (`jobno`, `refno`, `referenceno`) and its scans (`podInfoDTOList`, newest
 * first). A number the firm does not hold leaves `body` empty.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { countryCode, isoTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { chineseCountryCode } from '../linhan/countries.js';

export interface OuttrackTenant {
  /** The catalog id. */
  readonly carrier: string;
  /** The name errors and telemetry give. */
  readonly provider: string;
  /** The firm's guest page, which the lookup names as its referrer. */
  readonly page: string;
  /** The API base the page's `/static/api.config.json` gives as `OMS_URL`, ending in a slash. */
  readonly api: string;
  /** The firm's id on the system, from its page's address. */
  readonly companyId: string;
  /** The firm's code, when its page's address gives one. */
  readonly companyNo?: string;
  /** The kind of number the page asks for: `1` waybill numbers, `99` any of the waybill's numbers. */
  readonly queryType: '1' | '99';
  /** The firm's own wordings, read before the shared wording rules. */
  readonly statusMap?: CarrierStatusMap;
  /**
   * Whether the firm's status rows carry the waybill's destination country as their station wherever they are made,
   * so a station that names only a country places none of them.
   */
  readonly destinationStations?: boolean;
  /** The zone all the firm's rows are on, those abroad too, where its parcels show it. Unset, a scan keeps its wall clock alone. */
  readonly zone?: string;
}

// A waybill's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// Most firms' APIs are served over HTTPS; a few answer over plain HTTP only, as their pages do.
const API = /^https?:\/\/[a-z0-9.-]+(?::\d{2,5})?\/[a-z0-9-]+\/$/;
// The page sends what is typed, up to ten numbers a line each: taken here as one number of 5 to 40 letters, digits
// and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// A firm without its own map: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };
// A ZIP+4 code names the recipient's block: a station keeps its five digits.
const ZIP_ADD_ON = /\b(\d{5})-\d{4}\b/;
// The codes whose wording the page writes with the scan's station: their station is where the scan was made.
const STATION_CODES = new Set(['DF', 'AF', 'DA', 'PK', 'PU', 'BC']);
// The scan codes whose wording is the scan's status text, as the page shows them.
const STATUS_CODES = new Set(['ST', 'SJ', 'JS', 'JSC', 'RR', 'RS', 'RTR', 'RTC']);

// The system can write the destination's code before its name: "AU-澳大利亚".
const DESTINATION = /^([A-Z]{2})-/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A number on a 跨境V5 tracker, upper case and without spaces. */
export function normalizeOuttrackNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** The request a firm's page makes for one number. */
export function outtrackLookupUrl(tenant: OuttrackTenant, number: string): string {
  if (!API.test(tenant.api) || !/^\d{1,9}$/.test(tenant.companyId)) throw new TypeError(`Invalid 跨境V5 tenant ${tenant.carrier}`);
  const query = new URLSearchParams({ noList: number, queryType: tenant.queryType, companyId: tenant.companyId });
  if (tenant.companyNo) query.set('companyNo', tenant.companyNo);
  return `${tenant.api}oms/tms/tracequery/out/list?${query}`;
}

/** A scan's wall clock. The system writes no zone, and scans are made at stations in several countries. */
function wallClock(value: unknown, provider: string): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(provider, `${provider} returned an invalid scan time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(provider, `${provider} returned an invalid scan time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * A scan's wording as the page writes it from its code: the station and the next or previous one for departures
 * and arrivals, the status text for status scans, the remark otherwise. A part the scan leaves empty is left out.
 */
export function outtrackScanText(scan: Record<string, unknown>): string {
  const station = text(scan.scanStation, 120);
  const other = text(scan.ctrStation, 120);
  const scanno = text(scan.scanno, 64);
  const status = text(scan.scanStatus, 200);
  const remark = text(scan.remark, 500);
  const at = (value: string) => (value ? `【${value}】` : '');
  switch (text(scan.scanCode, 10)) {
    case 'DF': return `快件已离开${at(station)}${other ? `，下一网点是【${other}】` : ''}${scanno ? `，转运单号【${scanno}】` : ''}`;
    case 'AF': return `快件到达${at(station)}${other ? `，上一网点是【${other}】` : ''}${scanno ? `，转运单号【${scanno}】` : ''}`;
    case 'DA': return `快件已由${at(station)}发出`;
    case 'PK': return `${at(station)}已取到快件`;
    case 'PU': return `${at(station)}已收到快件`;
    case 'TN': return scanno ? `转【${scanno}】` : remark;
    case 'BC': return `${at(station)}已做班次交接扫描${scanno ? `，交接单号【${scanno}】` : ''}`;
    case 'RRD': return status && scanno ? `${status}【${scanno}】` : status;
    case 'RT': return `退返客户,退返方式为<${remark}>;${scanno ? `<${scanno}>` : ''}`;
    default: return STATUS_CODES.has(text(scan.scanCode, 10)) ? status : remark;
  }
}

/**
 * The reply for one number. A `result_code` other than 0 is the system's own failure; an empty `body` is a number
 * the firm does not hold. The waybill whose `jobno`, `refno` or `referenceno` is the number asked is read, as the
 * page picks it, with its destination; its scans are kept newest first on their wall clocks, dated on the firm's zone
 * where it has one, and staged by the firm's map, then by the shared wording rules. The order date and child waybills are not read.
 */
export function parseOuttrackReply(body: string, raw: string, tenant: OuttrackTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeOuttrackNumber(raw, provider);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
    throw new SchemaError(provider, `${provider} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.result_code !== 'number') throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (payload.result_code !== 0) throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  if (!Array.isArray(payload.body) || payload.body.length > 50) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (!payload.body.length) throw new NotFoundError(provider, `${provider} has no waybill under this number`);
  const waybill: unknown = (payload.body as unknown[]).find((item) => isRecord(item)
    && [item.jobno, item.refno, item.referenceno].some((value) => squeeze(text(value, 64)) === number));
  if (!isRecord(waybill)) throw new IndeterminateError(provider, `${provider} answered for another number`);
  const scans: unknown = waybill.podInfoDTOList ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);

  const map = tenant.statusMap ?? STATUS_MAP;
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans as unknown[]) {
    if (!isRecord(scan)) throw new SchemaError(provider, `${provider} returned an invalid scan`);
    const local = wallClock(scan.scanTime, provider);
    const description = clean(outtrackScanText(scan), 500);
    const station = text(scan.scanStation, 120).replace(ZIP_ADD_ON, '$1');
    // A status row's station that names only a country is, for some firms, the waybill's destination, written on rows
    // made in China too: it places nothing, and the row takes the firm's clock.
    const location = tenant.destinationStations && !STATION_CODES.has(text(scan.scanCode, 10)) && countryCode(station) ? '' : station;
    if (!description) continue;
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = map.stage(null, normalizeStatusWording(description));
    const worded = mapped ? { stage: mapped, source: 'carrier_map' } : classifyWording(description, 'in_transit');
    const instant = tenant.zone ? isoTime(local, tenant.zone) : null;
    events.push({ ...(instant ? { time: instant.iso, time_zone: tenant.zone, time_zone_basis: 'carrier' } : {}), local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(provider);
  // The page takes the first scan as the latest; a list that comes oldest first is turned around.
  if (events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, map);
  const stage = lead?.stage as Stage | undefined;
  const named = text(waybill.destName, 80);
  const destination = chineseCountryCode(DESTINATION.exec(named)?.[1] ?? named);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
export async function readOuttrack(number: string, tenant: OuttrackTenant, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(outtrackLookupUrl(tenant, number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(options.userAgent),
      Referer: `${new URL(tenant.page).origin}/` },
  }, { provider: tenant.provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(tenant.provider, `${tenant.provider} answered with a browser check`);
    }
    throw new TransportError(tenant.provider, `${tenant.provider} tracking lookup is unavailable`, { status: response.status });
  }
  return parseOuttrackReply(decodeText(bytes, 'utf-8'), number, tenant);
}

/** A firm's tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class OuttrackTracker {
  constructor(private readonly tenant: OuttrackTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeOuttrackNumber(raw, this.tenant.provider);
    const read = (signal: AbortSignal, timeoutMs: number) => readOuttrack(number, this.tenant,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** A firm's adapter: its tracker's lookup, and recognition from it. */
export function outtrackAdapter(tenant: OuttrackTenant): AdapterFactory {
  return (environment) => {
    const tracker = new OuttrackTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeOuttrackNumber(number, tenant.provider))),
    };
  };
}
