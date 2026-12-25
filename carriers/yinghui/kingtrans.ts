/**
 * The Kingtrans (金创) forwarder platform's public tracker, `/WebTrack` on a
 * tenant's host. Its page posts the numbers to `?action=list`, which keeps
 * them in the session it opens, and then asks `?action=repeat` in that session
 * for an XML record per number. The repeat request without that session
 * answers an empty record.
 */
import { load } from '../../core/transport/html.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { kingtransSigner, kingtransWording } from './contacts.js';

export interface KingtransTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The tenant's tracker host, as `https://<tenant>.kingtrans.net`. */
  readonly origin: string;
  /** A row's stage from its text without its contacts, or null when neither the tenant's map nor the shared rules know it. */
  readonly stage: (description: string) => ClassifiedWording | null;
  readonly statusMap: CarrierStatusMap;
  /**
   * The tenant's reading of what the record's track says beyond its rows: the result as the
   * platform's layout gives it, and the track's attribute by name, cleaned.
   */
  readonly track?: (result: CarrierResult, attribute: (name: string) => string) => CarrierResult;
  /** The tenant's reading of a row's time, given as the wall clock the page shows, with the row's text; else that wall clock. */
  readonly clock?: (written: string, description: string) => KingtransClock;
}

export type KingtransClock = Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> & { readonly local_time: string };

export interface KingtransOptions { fetcher?: typeof fetch; userAgent?: string }

// The page and a record are a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The tracker takes any waybill; the page allows 125 characters for ten of them.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
const SESSION = /^JSESSIONID=[A-Za-z0-9._-]{8,200}$/;
// "2026-01-02 08:30:00": a wall clock, on China's clock for the rows written in China and on the
// facility's for a partner's scans abroad, unless the tenant's `clock` says otherwise.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

/** A waybill on a Kingtrans tracker, without spaces. */
export function normalizeKingtransNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} waybills are 6 to 40 letters and digits`);
  return number;
}

/** A row's text as the tenant's staff wrote it, with the people and phones it names. */
export function kingtransText(value: string): string {
  return clean(value, 500).replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '');
}

function wallClock(value: string, provider: string): string {
  const match = CLOCK.exec(clean(value, 40));
  if (!match) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  const [, year, month, day, hour, minute, second] = match.map(Number) as [number, number, number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute) {
    throw new SchemaError(provider, `${provider} returned an invalid row time`);
  }
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`;
}

/**
 * The partner's number the page shows beside the waybill (转单号), and its carrier, when one other
 * carrier's high-confidence rule claims it: the record names no carrier.
 */
function handoff(partner: string, own: readonly string[], carrier: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  if (!NUMBER.test(partner) || own.includes(partner)) return {};
  const match = detectCarrierMatch(partner);
  return match.confidence === 'high' && match.carrier !== 'unknown' && match.carrier !== carrier
    ? { delivery_carrier: match.carrier, delivery_tracking_number: partner } : {};
}

/**
 * The record `?action=repeat` gives for one waybill: `xdoc > xout > track`, whose attributes name
 * the waybill (`billid`, the changed number `newbillid`, the partner's `transbillid` and the corporate
 * waybill `corpbillid`, each a number the tracker finds the record by), the line
 * (`rchannelid`) and the destination (`countryEn`), and whose `trackitem` children are the rows,
 * newest first, each a wall clock (`sdate`), a place and a text (`intro`). A track without
 * `transbillid` is the tracker's answer for a number it does not know. The track's status name (`trackstatusname`
 * 签收, whose code the tenants number differently) tells a delivery whose row nobody can read. The rows keep
 * their wall clocks: the forwarder writes China's and relays a partner's scans abroad on the facility's.
 * The customer's reference and the weight are never read, and the corporate waybill only binds the record
 * to the number asked.
 */
export function parseKingtransRecord(xml: string, raw: string, tenant: KingtransTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeKingtransNumber(raw, provider);
  if (CHALLENGE.test(xml.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
  const $ = load(xml, { xml: true });
  const out = $('xdoc > xout');
  if (out.length !== 1) throw new SchemaError(provider, `${provider} returned a reply without its record`);
  const tracks = out.children('track');
  // Without the session the list request opened, the record is empty.
  if (!tracks.length) throw new SchemaError(provider, `${provider} returned a record without the number`);
  if (tracks.length > 10) throw new SchemaError(provider, `${provider} returned an invalid record`);
  const numbersOf = (index: number) => ['billid', 'newbillid', 'transbillid', 'corpbillid']
    .map((name) => normalizeTrackingNumber(clean(tracks.eq(index).attr(name) ?? '', 64)));
  const index = tracks.toArray().findIndex((_, position) => numbersOf(position).includes(number));
  // The tracker's answer about a number other than the one asked: it says nothing about this one.
  if (index < 0) throw new IndeterminateError(provider, `${provider} answered for another number`);
  const track = tracks.eq(index);
  if (track.attr('transbillid') === undefined) throw new NotFoundError(provider, `${provider} has no waybill under this number`);
  const items = track.children('trackitem').filter((_, item) => $(item).attr('intro') !== undefined);
  if (items.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  // The rows as the status maps read them, without those that only name a person or a phone.
  const steps: CarrierEvent[] = [];
  for (const item of items.toArray()) {
    const row = $(item);
    const local = wallClock(row.attr('sdate') ?? '', provider);
    const description = kingtransText(row.attr('intro') ?? '');
    if (!description) continue;
    const location = clean(row.attr('place') ?? '', 120);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const wording = kingtransWording(description);
    const staged = tenant.stage(wording || description);
    const event: CarrierEvent = {
      ...(tenant.clock?.(local, description) ?? { local_time: local }), description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    events.push(event);
    if (wording || staged) steps.push({ ...event, description: wording || description });
  }
  if (!events.length) throw new NoHistoryError(provider);

  const latest = events[0]!;
  const lead = leadingScan(steps, tenant.statusMap);
  // 签收, signed for, is the record's own word on the parcel: it stands when nobody can read the newest row.
  const signedFor = !latest.stage && lead?.stage !== 'delivered' && lead?.stage !== 'returned'
    && /^已?签收$/.test(clean(track.attr('trackstatusname') ?? '', 40));
  const stage = signedFor ? 'delivered' : lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? events.map((event) => kingtransSigner(event.description ?? '')).find(Boolean) : undefined;
  const [billid, newbillid, transbillid] = numbersOf(index) as [string, string, string, string];
  const service = clean(track.attr('rchannelid') ?? '', 80);
  const destination = countryCode(clean(track.attr('countryEn') ?? '', 60));
  const result: CarrierResult = {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: (signedFor ? undefined : lead!.stage_source) ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time! }),
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...handoff(transbillid, [number, billid, newbillid], tenant.carrier),
    ...(billid && billid !== number && NUMBER.test(billid) ? { canonical_tracking_number: billid } : {}),
    events,
  };
  return tenant.track ? tenant.track(result, (name) => clean(track.attr(name) ?? '', 300)) : result;
}

/** The session the list request opened, from its `Set-Cookie`. */
function sessionCookie(response: Response): string | undefined {
  return response.headers.getSetCookie().map((header) => header.split(';', 1)[0]!.trim()).find((pair) => SESSION.test(pair));
}

/**
 * One lookup: the list request with the number, whose page must hold it back in its form, then
 * the repeat request in the session the first opened. Both share `timeoutMs`.
 */
export async function readKingtrans(number: string, tenant: KingtransTenant, options: KingtransOptions,
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { provider, origin } = tenant;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': userAgentOf(options.userAgent) };
  const post = async (action: string, body: URLSearchParams, extra: Record<string, string>) => {
    const { response, bytes } = await fetchBounded(`${origin}/WebTrack?action=${action}`, {
      method: 'POST', signal, body: body.toString(), headers: { ...headers, ...extra },
    }, { provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: remaining(), redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 404, 405, 410] });
    // Anything but HTTP 200 is a moved route or a request the server now refuses.
    if (response.status !== 200) throw new TransportError(provider, `${provider} tracking lookup is unavailable`, { status: response.status });
    return { response, text: decodeText(bytes, 'utf-8') };
  };

  const list = await post('list', new URLSearchParams({ bills: number, istrack: 'false', language: 'zh', zhongXingTrackMaxNum: '10' }),
    { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', Referer: `${origin}/WebTrack` });
  if (CHALLENGE.test(list.text.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
  const form = load(list.text)('form#ks_trackform textarea[name=bills]');
  if (form.length !== 1) throw new SchemaError(provider, `${provider} returned a tracking page without its form`);
  if (normalizeTrackingNumber(clean(form.text(), 200)) !== number) throw new IndeterminateError(provider, `${provider} kept another number`);
  const cookie = sessionCookie(list.response);
  if (!cookie) throw new SchemaError(provider, `${provider} opened no tracking session`);

  const record = await post('repeat', new URLSearchParams({ billids: number, indexes: '0', billid: number, isRepeat: 'no', language: 'zh' }), {
    Accept: 'application/xml, text/xml, */*; q=0.01', Cookie: cookie, 'X-Requested-With': 'XMLHttpRequest',
    Referer: `${origin}/WebTrack?action=list`,
  });
  return parseKingtransRecord(record.text, number, tenant);
}
