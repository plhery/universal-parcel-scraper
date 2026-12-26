/**
 * The guest tracker of goto56's ITS, a system Chinese forwarders run on their own hosts or on goto56's:
 * `<host>/guest-track?nos=<numbers>&companyId=<id>` asks `<host>/its-api/guest/queryTrack` for the same numbers and
 * company with no cookie, token or CAPTCHA. The reply, `{code, msg, data}`, lists in `data` each waybill found under the
 * number asked (`number`), with the number of the carrier that delivers it (`oriNumber`), its destination
 * (`destCountry`) and its scans (`events`, newest first), each with a wall clock and its offset. A number the firm
 * does not hold and one without a scan yet get the same answer, code 500 with `此单尚未生成轨迹`.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

type Partner = Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'>;

export interface ItsTenant {
  /** The catalog id. */
  readonly carrier: string;
  /** The name errors and telemetry give. */
  readonly provider: string;
  /** The host the firm's guest page is on, as an origin. */
  readonly origin: string;
  /** The firm's id on its system, from its page's address or its start page's own request. */
  readonly companyId: string;
  /** The firm's waybill numbers, upper case and without spaces. */
  readonly number: RegExp;
  /** The numbers in words, for an input that is none. */
  readonly shape: string;
  /** The firm's own wordings, read before the shared wording rules. */
  readonly statusMap: CarrierStatusMap;
  /** A row's wording that is no scan, as an estimate written ahead. */
  readonly ignored?: (wording: string) => boolean;
  /** The carrier that delivers the parcel under `onward`, as a line of the firm's rows names it; newest first. */
  readonly partner?: (wordings: readonly string[], onward: string, number: string) => Partner;
}

// A waybill's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
const REDIRECTS = [301, 302, 303, 307, 308];
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const OFFSET = /^[+-](?:0\d|1[0-4]):[0-5]\d$/;
const ONWARD = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
/** The answer for a number without a scan, known or not: "no track has been made for this waybill yet". */
const NO_TRACK = /尚未生成轨迹/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A firm's waybill number. */
export function normalizeItsNumber(raw: string, tenant: ItsTenant): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!tenant.number.test(number)) throw new InvalidInputError(tenant.provider, `${tenant.provider} numbers are ${tenant.shape}`);
  return number;
}

/** The request a firm's guest page makes for one number. */
export function itsLookupUrl(tenant: ItsTenant, number: string): string {
  return `${tenant.origin}/its-api/guest/queryTrack?${new URLSearchParams({ nos: number, companyId: tenant.companyId })}`;
}

/** A scan's wall clock, and its place in time: the instant its offset gives, or the wall clock where it states none. */
function scanTime(row: Record<string, unknown>, provider: string): { local: string; at: Pick<CarrierEvent, 'time' | 'local_time'> } {
  const match = CLOCK.exec(text(row.time, 40));
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Read back in UTC, only a clock the calendar holds stays as it was written.
  if (!local || explicitOffsetTime(`${local}Z`)?.iso.slice(0, 19) !== local) throw new SchemaError(provider, `${provider} returned an invalid scan time`);
  const offset = text(row.timeZone, 10);
  const instant = OFFSET.test(offset) ? explicitOffsetTime(`${local}${offset}`) : null;
  return { local, at: instant ? { time: instant.iso } : { local_time: local } };
}

/** A scan's place: the city with its country where the row gives both apart, else the place as written. The postcode is the facility's and is left out. */
function place(row: Record<string, unknown>): string {
  const city = text(row.eventCity, 80);
  const country = text(row.eventCountry, 40);
  const location = city && country ? `${city}, ${country}` : text(row.location, 120);
  return /[\p{L}\p{N}]/u.test(location) ? location : '';
}

/** The number the parcel is delivered under, and its carrier when a row names it or the number is one carrier's alone. */
function onwardOf(tenant: ItsTenant, waybill: Record<string, unknown>, wordings: readonly string[], number: string): Partner {
  const onward = normalizeTrackingNumber(text(waybill.oriNumber, 64));
  if (!ONWARD.test(onward) || onward === number) return {};
  const named = tenant.partner?.(wordings, onward, number);
  if (named?.delivery_carrier) return named;
  const match = detectCarrierMatch(onward);
  const sure = match.confidence === 'high' && match.carrier !== 'unknown' && (match.carrier as string) !== tenant.carrier;
  return { ...(sure ? { delivery_carrier: match.carrier } : {}), delivery_tracking_number: onward };
}

/**
 * The reply for one number. The waybill listed under the number asked is read: its scans newest first, each at the
 * instant its offset gives and staged by the firm's map, then by the shared wording rules; its destination; and the
 * number it is delivered under. The channel, the origin and the reply's status codes are not read.
 */
export function parseItsReply(body: string, raw: string, tenant: ItsTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeItsNumber(raw, tenant);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch (cause) {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`, { cause });
    throw new SchemaError(provider, `${provider} returned a reply that is not its tracking JSON`, { cause });
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (payload.code !== 0) {
    if (NO_TRACK.test(text(payload.msg, 200))) throw new NotFoundError(provider, `${provider} has no track for this number`);
    throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  }
  // The page takes a list of waybills or a single one.
  const waybills: unknown[] = Array.isArray(payload.data) ? payload.data : [payload.data];
  const waybill = waybills.find((item) => isRecord(item) && normalizeTrackingNumber(text(item.number, 64)) === number);
  if (!isRecord(waybill)) {
    if (waybills.some(isRecord)) throw new IndeterminateError(provider, `${provider} answered for another number`);
    throw new SchemaError(provider, `${provider} returned a reply without a waybill`);
  }
  const rows: unknown = waybill.events ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);

  const seen = new Set<string>();
  const scans: { local: string; wording: string; event: CarrierEvent }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid scan`);
    const description = text(row.content, 600);
    if (!description || tenant.ignored?.(description)) continue;
    const { local, at } = scanTime(row, provider);
    const location = place(row);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = tenant.statusMap.stage(null, normalizeStatusWording(description));
    const worded = mapped ? { stage: mapped, source: 'carrier_map' } : classifyWording(description, 'in_transit');
    scans.push({ local, wording: description, event: { ...at, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  // The page takes the first scan as the latest; a list that comes oldest first is turned around.
  if (scans.length > 1 && scans[0]!.local < scans.at(-1)!.local) scans.reverse();
  const partner = onwardOf(tenant, waybill, scans.map(({ wording }) => wording), number);
  if (!scans.length) {
    throw new NoHistoryError(provider, undefined, { deliveryCarrier: partner.delivery_carrier, deliveryTrackingNumber: partner.delivery_tracking_number });
  }
  const events = scans.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, tenant.statusMap);
  const stage = lead?.stage as Stage | undefined;
  const destination = countryCode(text(waybill.destCountry, 40));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...partner,
    events,
  };
}

/** A firm's tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class ItsTracker {
  constructor(private readonly tenant: ItsTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const { tenant } = this;
    const number = normalizeItsNumber(raw, tenant);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(itsLookupUrl(tenant, number), { method: 'GET', signal, headers: {
        Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN', 'User-Agent': userAgentOf(this.options.userAgent),
        Referer: `${tenant.origin}/guest-track`,
      } }, { provider: tenant.provider, fetcher: this.options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 405, 410] });
      const body = decodeText(bytes, 'utf-8');
      if (response.status === 200) return parseItsReply(body, number, tenant);
      if (response.status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(tenant.provider, `${tenant.provider} answered with a browser check`);
      throw new TransportError(tenant.provider, `${tenant.provider} tracking lookup is unavailable`, { status: response.status });
    };
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** A firm's adapter: its tracker's lookup, and recognition from it. */
export function itsAdapter(tenant: ItsTenant): AdapterFactory {
  return (environment) => {
    const tracker = new ItsTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeItsNumber(number, tenant))),
    };
  };
}
