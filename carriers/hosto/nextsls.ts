/**
 * The NextSLS forwarder platform's guest tracker: `/tracking/app` on a tenant's host
 * (`<tenant>.nextsls.com`), which asks `?inajax=1&tracking_number=<number>`, or a tenant's page on the
 * shared trace tracker (`tracking.nextsls.com/trace?app=<id>`), which asks
 * `/rest/trace/tracking/lists?app=<id>&number=<number>`. Both answer the same JSON: `status` 1 with
 * `data.shipment` for a shipment the tenant knows by its shipment id, the client's reference or the
 * delivery carrier's number, else `status` 0 with the platform's generic failure
 * ("抱歉！操作失败，请重新操作。"), which is also its answer when the lookup fails. That failure is
 * inconclusive, never a missing parcel.
 */
import { brandCarrierIds, carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { chineseCountryCode } from '../linhan/countries.js';
import { NEXTSLS_NUMBER } from './number.js';

export interface NextSlsTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The tenant's tracker host, as `https://<tenant>.nextsls.com`, or the shared `https://tracking.nextsls.com`. */
  readonly origin: string;
  /** The tenant's id on the shared trace tracker, when its page is there rather than on its own host. */
  readonly app?: string;
  /** A row's stage from its text, or null when neither the tenant's map nor the shared rules know it. */
  readonly stage: (description: string) => ClassifiedWording | null;
  readonly statusMap: CarrierStatusMap;
}

export interface NextSlsOptions { fetcher?: typeof fetch; userAgent?: string }

// A shipment's reply is a few kilobytes.
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
// "2026-02-07 11:25:33": a wall clock. The forwarder's staff date a row they type by its day alone, at 00:00:00.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
// "已签收 Delivered , FR": the row's words, then its place after a spaced comma.
const PLACE = /^(.*\S)\s+,\s+([^,]*(?:,[^,]*)?)$/u;
// The platform's own rows, which tenants' histories carry beside the ones their staff type: the order
// booked ("已下单"), a hub taking the goods in ("广州集散中心 已收货"), a hub sending them on
// ("深圳集散中心 发往 重庆") and the shipment leaving ("已发运").
const PLATFORM_ROWS: readonly (readonly [RegExp, Stage])[] = [
  [/^已下单$/u, 'registered'],
  [/^\S+ 已收货$/u, 'accepted'],
  [/^\S+ 发往 \S+$/u, 'in_transit'],
  [/^已发运$/u, 'in_transit'],
];
const CONTACT = /电话|手机|致电|联系|电联|快递员|派送员|派件员|配送员|业务员|司机|姓名|签收人|代收人|收件人|收货人(?!已)|\d{7,}/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

// A forwarder without the postcode types a stand-in, such as a dash or one digit over and over.
const POSTCODE = /^(?=.*\d)[\p{L}\d][\p{L}\d -]{2,11}$/u;
const ONE_DIGIT = /^(\d)\1+$/;

/** The stage of one of the platform's own rows, or undefined for a row a tenant's staff typed. */
export function nextSlsPlatformStage(description: string): Stage | undefined {
  return PLATFORM_ROWS.find(([pattern]) => pattern.test(description))?.[1];
}

/** A number as the tracker holds it: upper case, without spaces, keeping its hyphens and underscores. */
function squeeze(value: string): string {
  return value.toUpperCase().replace(/\s+/gu, '');
}

/** A shipment id or reference on a NextSLS tracker, without spaces. A client's reference keeps its hyphens: the tracker does not know it without them. */
export function normalizeNextSlsNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NEXTSLS_NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} shipment numbers are 3 to 40 letters, digits, hyphens and underscores`);
  return number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A row's wall clock, or its day alone when the row is dated at 00:00:00. */
function wallClock(value: unknown, provider: string): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  const [, year, month, day, hour, minute, second] = match.map(Number) as [number, number, number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute) {
    throw new SchemaError(provider, `${provider} returned an invalid row time`);
  }
  const dayOnly = `${match[1]}-${match[2]}-${match[3]}`;
  return hour || minute || second ? `${dayOnly}T${match[4]}:${match[5]}:${match[6]}` : dayOnly;
}

/** A row's words and place, without the clauses that name a person or give a phone, and its whole sentence. */
function row(value: unknown): { description: string; location: string; sentence: string } {
  const info = text(value, 1000);
  const placed = PLACE.exec(info);
  const words = placed ? placed[1]! : info;
  const kept = words.split(/(?<=[，,；;。])/u).filter((clause) => !CONTACT.test(clause)).join('');
  const description = clean(kept, 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '');
  const location = placed ? clean(placed[2]!.replace(/^\*\s*,\s*/u, ''), 120) : '';
  return { description, location: location === '*' ? '' : location, sentence: words };
}

/**
 * The delivery carrier the reply names by its code and that carrier's number ("UPS" and
 * "1ZH870646813349738"), when the number is one of the carrier's, or of a network of its brand. A
 * number that several networks of the brand could have issued goes without a carrier.
 */
function deliveryPartner(code: string, value: string, asked: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const number = normalizeTrackingNumber(value);
  if (!code || number === normalizeTrackingNumber(asked) || !/^(?=.*\d)[A-Z0-9]{8,40}$/.test(number)) return {};
  const detected = detectCarrierMatch(number);
  const named = carrierIdFromName(code);
  const fits = (named ? [named] : brandCarrierIds(code)).filter((id) => (detected.candidates as string[]).includes(id));
  const [carrier, ...others] = fits.length > 1 ? fits.filter((id) => (detected.preferred as string[]).includes(id)) : fits;
  if (!fits.length) return {};
  return { ...(carrier && !others.length ? { delivery_carrier: carrier } : {}), delivery_tracking_number: number };
}

/**
 * The reply for one number. `data.shipment` names the shipment (`shipment_id`, the client's
 * `client_reference`, `ext_number` and the last-mile carrier's `outer_carrier_tracking_number`),
 * its `status` and its `traces`, newest first, each a wall clock (`time`) and its words and place
 * (`info`). The platform's own rows are staged by their wording, the others by the tenant's. The
 * rows keep their wall clocks, China's for those written there; a row dated at 00:00:00 keeps its
 * day alone. The destination is its country, which the reply names in Chinese, and its postcode. The
 * courier, the signer and the pickup point are the ones a row's whole sentence names.
 */
export function parseNextSlsReply(body: string, raw: string, tenant: NextSlsTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeNextSlsNumber(raw, provider);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`);
  }
  if (!isRecord(payload) || (payload.status !== 0 && payload.status !== 1)) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  // The platform's one failure, for an unknown number and a failed lookup alike.
  if (payload.status === 0) throw new IndeterminateError(provider, `${provider} answered with its generic failure`);
  const shipment = isRecord(payload.data) ? payload.data.shipment : undefined;
  if (!isRecord(shipment) || !Array.isArray(shipment.traces)) throw new SchemaError(provider, `${provider} returned a reply without its shipment`);
  // The delivery carrier's number comes after its code: "UPS 1ZH870646813349738".
  const code = text(shipment.outer_carrier_code, 40).toUpperCase();
  const outer = text(shipment.outer_carrier_tracking_number, 80);
  const delivery = code && outer.toUpperCase().startsWith(`${code} `) ? outer.slice(code.length + 1) : outer;
  const numbers = [text(shipment.shipment_id, 64), text(shipment.client_reference, 64), text(shipment.ext_number, 64), delivery]
    .map(squeeze);
  if (!numbers.includes(number)) throw new IndeterminateError(provider, `${provider} answered for another number`);
  if (shipment.traces.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const trace of shipment.traces) {
    if (!isRecord(trace)) throw new SchemaError(provider, `${provider} returned an invalid row`);
    const local = wallClock(trace.time, provider);
    const { description, location, sentence } = row(trace.info);
    if (!description) continue;
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const platform = nextSlsPlatformStage(description);
    const staged = platform ? { stage: platform, source: 'carrier_map' } : tenant.stage(description);
    const event: CarrierEvent = {
      local_time: local, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    sentences.set(event, sentence);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(provider);

  const latest = events[0]!;
  const lead = leadingScan(events, tenant.statusMap);
  const stage = lead?.stage as Stage | undefined;
  const id = numbers[0]!;
  const destination = chineseCountryCode(text(shipment.country, 80));
  const postcode = text(shipment.postcode, 20), known = POSTCODE.test(postcode) && !ONE_DIGIT.test(postcode);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(id && id !== number && NEXTSLS_NUMBER.test(id) ? { canonical_tracking_number: id } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(known ? { receiver_address: postcode } : {}),
    ...deliveryPartner(code, delivery, number),
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}

/** One lookup on the tenant's tracker. */
export async function readNextSls(number: string, tenant: NextSlsTenant, options: NextSlsOptions,
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { provider, origin, app } = tenant;
  const url = app
    ? `${origin}/rest/trace/tracking/lists?app=${encodeURIComponent(app)}&number=${encodeURIComponent(number)}`
    : `${origin}/tracking/app?inajax=1&tracking_number=${encodeURIComponent(number)}`;
  const { response, bytes } = await fetchBounded(url, {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'User-Agent': userAgentOf(options.userAgent),
      'X-Requested-With': 'XMLHttpRequest', Referer: app ? `${origin}/trace?app=${encodeURIComponent(app)}` : `${origin}/tracking/app` },
  }, { provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs, redirect: 'manual',
    allowHttpStatuses: [301, 302, 303, 307, 308, 400, 404, 405, 410] });
  // Anything but HTTP 200 is a moved route or a request the server now refuses.
  if (response.status !== 200) throw new TransportError(provider, `${provider} tracking lookup is unavailable`, { status: response.status });
  return parseNextSlsReply(decodeText(bytes, 'utf-8'), number, tenant);
}
