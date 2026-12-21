import { DateTime } from 'luxon';
import { returnedTrackingNumber } from '../../core/detection/returned.js';
import { BudgetExceededError, ChallengeError, IndeterminateError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { HoldKind, serviceTag } from '../../core/runner/holds.js';
import { classifyWording, languageStageStatus } from '../../core/status/index.js';
import { explicitOffsetTime, type ParsedTime } from '../../core/time/index.js';
import { clean, type TrawlClient } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { normalizeJdNumber } from './parser.js';
import { jdLogisticsStatus } from './status.js';
import { withoutCourierContact, withoutDeliveryPlace } from './wording.js';

const PROVIDER = 'JD Logistics';
export const JD_DOMESTIC_TRACK = 'https://www.jdl.com/waybill/trackNoPin';
export const JD_DOMESTIC_PROXY = 'https://api.jdl.com/waybillQuery/trackWaybill';
/** The search of the page that opens its puzzle at once, which lists the waybills as `obj.trackData`. */
export const JD_DOMESTIC_TRACK_NEW = 'https://www.jdl.com/waybill/trackNoPinNew';
const CAPTURED = [JD_DOMESTIC_TRACK, JD_DOMESTIC_PROXY, JD_DOMESTIC_TRACK_NEW];
const PAGE = 'https://www.jdl.com/orderSearch/';
const WAYBILL = /^JD(?:\d{13}|[A-Z]\d{12}|[A-Z]{2}\d{11})$/;
const DOMESTIC = /^JD(?:0\d{12}|[JKVX]\d{12}|V[ABC]\d{11}|A[PZ]\d{11})$/;
const INTERNATIONAL = /^JDW\d{12}$/;

/**
 * Where a JD waybill is asked, by its series: the domestic page for mainland series, the
 * international feed for JDW, both in that order for a series not seen yet, and the
 * international feed alone for anything else. A route, never evidence that JD holds the number.
 */
export type JdRoute = 'domestic' | 'international' | 'either';
export function jdRoute(number: string): JdRoute {
  if (DOMESTIC.test(number)) return 'domestic';
  return WAYBILL.test(number) && !INTERNATIONAL.test(number) ? 'either' : 'international';
}
export const jdDomesticUrl = (number: string): string => `${PAGE}?${new URLSearchParams({ waybillCodes: normalizeJdNumber(number) })}`;

const COURIER_ROLE = '快递员|京东小哥|快递小哥|揽收员|配送员';
/**
 * Status phrases that name a role, never the person, and run on past a word the contact cut stops at.
 * A scan that opens with one keeps that phrase alone, without the person's name, and nothing after it.
 */
const ROLE_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  // "您的快件将由快递员<name>上门取件，联系电话：<phone>": a courier is assigned to collect the parcel.
  [new RegExp(`^(您的快件将由)(${COURIER_ROLE})[^，,。；;：:（(）)【】\\s]{0,16}?(上门取件|上门揽收|揽收|取件)`, 'u'), '$1$2$3'],
  // "已与收件人约定新的派送时间（<date> <time>），待再次派送，快递员电话：<phone>": a round agreed with the recipient.
  [/^(已与收件人约定(?:新|好|了)?的派送时间)([（(]\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?(?: ?[-~至] ?\d{2}:\d{2})?[）)])?(，待再次派送)?/u, '$1$2$3'],
];

/** Drop the part naming a courier, contact or recipient; the scan's status remains. */
export function jdDomesticWording(raw: unknown): string {
  const text = withoutDeliveryPlace(withoutCourierContact(clean(raw, 2000)))
    .replace(/由[^，。；;]{1,100}签收/gu, '签收')
    .replace(/((?:已|成功)签收)[，,。；;].*$/u, '$1');
  for (const [phrase, replacement] of ROLE_PHRASES) {
    const match = phrase.exec(text);
    if (match) return match[0].replace(phrase, replacement);
  }
  const contact = /配送员|快递员|揽收员|京东小哥|快递小哥|签收人|收件人|联系电话|联系方式|手机号码?|电话(?:号码?)?|signed(?: for)? by|recipient(?: name)?\s*:|courier(?: name| phone)?\s*:/iu.exec(text);
  const head = (contact ? text.slice(0, contact.index) : text).replace(/[\s，,；;。:：（(【]+$/u, '').trim();
  if (head) return head;
  // A courier-first sentence can still contain one unambiguous status phrase.
  // Keep that phrase, never the group's current status for an older row.
  return /正在(?:为您)?(?:派送|配送)|派送失败|已揽收|揽收成功|已取件|取件成功|已退回|退回成功/u.exec(text)?.[0] ?? '';
}

function clock(row: Record<string, unknown>): { time?: string; local_time?: string } {
  // The official page uses createTime, otherwise trackDay + trackTime. An
  // explicitly supplied epoch/offset stays an instant; an offset-less clock
  // stays local. This does not guess a zone from the page's Chinese locale.
  const raw = row.createTime ?? (typeof row.trackDay === 'string' && typeof row.trackTime === 'string'
    ? `${row.trackDay} ${row.trackTime}` : null);
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 946684800000 && raw < 4102444800000) {
    return { time: DateTime.fromMillis(raw, { zone: 'UTC' }).toISO()! };
  }
  if (typeof raw !== 'string' || raw.length > 80) throw new SchemaError(PROVIDER, 'JD domestic history has no readable scan clock');
  const value = raw.trim();
  if (/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) {
    const stated: ParsedTime | null = explicitOffsetTime(value);
    if (!stated) throw new SchemaError(PROVIDER, 'JD domestic history has an invalid stated clock');
    return { time: stated.iso };
  }
  const wall = value.replace('T', ' ').replace(/\//g, '-');
  for (const format of ['yyyy-MM-dd HH:mm:ss.SSS', 'yyyy-MM-dd HH:mm:ss', 'yyyy-MM-dd HH:mm']) {
    const date = DateTime.fromFormat(wall, format, { zone: 'UTC' });
    if (date.isValid && date.toFormat(format) === wall) return { local_time: date.toFormat("yyyy-MM-dd'T'HH:mm:ss") };
  }
  throw new SchemaError(PROVIDER, 'JD domestic history has an invalid scan clock');
}

export function parseJdDomestic(payload: unknown, raw: string): CarrierResult {
  const number = normalizeJdNumber(raw);
  // The older searches list the waybills as `obj`, the newer one as `obj.trackData` and without `exists`.
  const listed = isRecord(payload) && isRecord(payload.obj) ? payload.obj.trackData : isRecord(payload) ? payload.obj : undefined;
  if (!isRecord(payload) || payload.code !== 1 || !Array.isArray(listed) || !listed.length) {
    // In particular, -200010 after a guest-session mismatch is not NotFound.
    throw new IndeterminateError(PROVIDER, 'JD domestic tracking returned no verified shipment');
  }
  if (listed.length !== 1 || !isRecord(listed[0]) || returnedTrackingNumber(listed[0].rawWaybillCode) !== number) {
    throw new SchemaError(PROVIDER, 'JD domestic tracking returned a different or ambiguous shipment');
  }
  const item = listed[0];
  if (item.exists === false) throw new NotFoundError(PROVIDER);
  const known = item.exists === true || (listed !== payload.obj && item.exists == null);
  if (!known || !Array.isArray(item.traceAllVoList) || item.traceAllVoList.length > 100) {
    throw new SchemaError(PROVIDER, 'JD domestic tracking returned an incomplete shipment');
  }
  const events: CarrierEvent[] = [];
  let rows = 0, wordless = 0;
  for (const group of item.traceAllVoList) {
    if (!isRecord(group) || !Array.isArray(group.traceVoList) || group.traceVoList.length > 200) {
      throw new SchemaError(PROVIDER, 'JD domestic tracking returned incomplete history');
    }
    for (const row of group.traceVoList) {
      if (!isRecord(row) || ++rows > 2000) throw new SchemaError(PROVIDER, 'JD domestic history exceeds its limits');
      if (row.operateMessage != null && typeof row.operateMessage !== 'string') {
        throw new SchemaError(PROVIDER, 'JD domestic history has an incomplete scan');
      }
      const time = clock(row);
      const description = jdDomesticWording(row.operateMessage);
      // Contact-only or wordless rows cannot describe progress. Keep the
      // remaining verified scans, but never present the shortened list as full.
      if (!description) { wordless++; continue; }
      const code = typeof row.state === 'string' || typeof row.state === 'number' ? clean(String(row.state), 40) : '';
      const mapped = code ? jdLogisticsStatus(code, description) : undefined;
      const classification = classifyWording(description);
      events.push({ description, ...time, ...(code ? { provider_code: code } : {}),
        ...(mapped ? { stage: mapped.stage, stage_source: 'carrier_map' }
          : classification.source !== 'none' ? { stage: classification.stage, stage_source: classification.source } : {}) });
    }
  }
  if (!events.length) throw new IndeterminateError(PROVIDER, 'JD domestic tracking returned a known shipment without scans');
  // The page lists scans oldest first. Explicit instants sort exactly; JD's domestic network keeps
  // mainland China's single clock, so wall clocks without an offset sort as they are.
  if (events.every(event => event.time)) events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  else if (events.every(event => event.local_time)) events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const seen = new Set<string>();
  const unique = events.filter(event => { const key = JSON.stringify(event); if (seen.has(key)) return false; seen.add(key); return true; });
  const kept = unique.slice(0, 100), latest = kept[0]!;
  const coded = latest.provider_code ? jdLogisticsStatus(latest.provider_code, latest.description!) : undefined;
  const classification = classifyWording(latest.description!);
  return { status: coded?.status ?? (classification.source !== 'none' ? languageStageStatus(classification.stage) : 'unknown'),
    ...(latest.stage ? { current_stage: latest.stage, current_stage_source: latest.stage_source } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(wordless || unique.length > kept.length ? { history_truncated: true } : {}), events: kept };
}

/** The page asked for the last four digits of a phone, as it does even for a number JD never issued. */
const phoneAsked = () => new IndeterminateError(PROVIDER, 'JD Logistics shows this waybill only with the last four digits of the recipient’s or sender’s phone',
  { reason: 'phone_required' });

/** How long a waybill the page asked phone digits for goes without a browser read. */
export const JD_PHONE_REST_MS = 24 * 3_600_000;
/** The most waybills kept; the oldest goes first. */
const PHONE_RESTS_KEPT = 10_000;

/**
 * Until when each waybill the page asked phone digits for gets that answer again without a browser read, by its
 * `serviceTag`: the page goes on asking them, each read costs a session and a puzzle, and the providers that can still
 * answer wait for its end. A restart forgets them unless the host keeps adapters' holds (`keepAdapterHolds`), whose
 * store then holds no tracking number; a waybill that shares a tag waits that rest out.
 */
const phoneRests = new Map<string, number>();
const phoneHolds = new HoldKind('jd-logistics-phone-asked', rest);

function rest(tag: string, until: number): void {
  phoneRests.delete(tag);
  phoneRests.set(tag, Math.min(until, Date.now() + JD_PHONE_REST_MS));
  if (phoneRests.size > PHONE_RESTS_KEPT) phoneRests.delete(phoneRests.keys().next().value!);
}

/** The domestic page's answer, without a browser read while the page's last one asked for phone digits. */
export async function jdDomesticLookup(trawl: TrawlClient, number: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
  const tag = serviceTag(number);
  if ((phoneRests.get(tag) ?? 0) > Date.now()) throw phoneAsked();
  try {
    return await jdDomesticBrowser(trawl, number, signal, remainingMs);
  } catch (error) {
    if (error instanceof IndeterminateError && error.reason === 'phone_required') {
      const until = Date.now() + JD_PHONE_REST_MS;
      rest(tag, until);
      phoneHolds.save(tag, until);
    }
    throw error;
  }
}

export async function jdDomesticBrowser(trawl: TrawlClient, number: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
  const timeoutMs = Math.min(40_000, Math.floor(remainingMs - 2000));
  if (timeoutMs < 5000) throw new BudgetExceededError(PROVIDER, remainingMs);
  const page = await trawl.scrape({ url: jdDomesticUrl(number), skipHttp: true, maxTier: 3,
    captureResponses: CAPTURED, maxTimeout: timeoutMs, settleTimeout: timeoutMs },
  { provider: PROVIDER, timeoutMs, signal, requireSolved: false, captureWindow: 'last', maxBytes: 2_000_000 });
  signal.throwIfAborted();
  const rows = page.capturedResponses.filter(row => CAPTURED.includes(row.url));
  const response = rows.at(-1);
  if (!response) {
    const marker = page.capturedResponses.filter(row => row.url === PAGE).at(-1);
    if (marker?.error === 'jd-domestic-budget') throw new BudgetExceededError(PROVIDER, remainingMs);
    if (marker?.status === 429 || page.statusCode === 429) throw new RateLimitedError(PROVIDER);
    if (marker?.status === 403 || page.statusCode === 403) throw new ChallengeError(PROVIDER);
    // The page asks for the last four digits of the recipient's or sender's phone, even for a number JD never issued:
    // the guest search says nothing about the parcel without them.
    if (marker?.error === 'jd-domestic-phone_required') throw phoneAsked();
    if (!marker || !['jd-domestic-unreadable', 'jd-domestic-stale_puzzle', 'jd-domestic-guest_session_changed', 'jd-domestic-verification_refused'].includes(marker.error ?? '')) {
      throw new TransportError(PROVIDER, 'JD domestic browser service did not prepare tracking');
    }
    throw new ChallengeError(PROVIDER, 'JD domestic verification did not produce a bound tracking request', { reason: 'verification_unreadable' });
  }
  if (rows.length > 3 || rows.some(row => row.trackingNumberSubmitted !== number)) throw new SchemaError(PROVIDER, 'JD domestic response is not bound to the requested waybill');
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER);
  if (response.status !== 200 || response.error || response.truncated || response.base64Encoded || !response.body) {
    throw new TransportError(PROVIDER, 'JD domestic tracking response is incomplete');
  }
  let payload: unknown;
  try { payload = JSON.parse(response.body); } catch { throw new SchemaError(PROVIDER, 'JD domestic tracking returned invalid JSON'); }
  return parseJdDomestic(payload, number);
}
