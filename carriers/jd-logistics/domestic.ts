import { DateTime } from 'luxon';
import { returnedTrackingNumber } from '../../core/detection/returned.js';
import {
  BudgetExceededError, ChallengeError, IndeterminateError, InputRequiredError, NotFoundError, RateLimitedError, SchemaError, TransportError,
  UpstreamHttpError, UpstreamNetworkError,
} from '../../core/errors/index.js';
import type { TrackingInput } from '../../core/adapter/index.js';
import { roundCourierFields, sinceLastRound } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { HoldKind, serviceTag } from '../../core/runner/holds.js';
import { classifyWording, languageStageStatus } from '../../core/status/index.js';
import { explicitOffsetTime, type ParsedTime } from '../../core/time/index.js';
import { clean, type TrawlClient } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { normalizeJdNumber } from './parser.js';
import { jdLogisticsStatus } from './status.js';
import { jdDomesticNames, jdDomesticShown, jdDomesticSite, jdDomesticWording } from './wording.js';

const PROVIDER = 'JD Logistics';
export const JD_DOMESTIC_TRACK = 'https://www.jdl.com/waybill/trackNoPin';
export const JD_DOMESTIC_PROXY = 'https://api.jdl.com/waybillQuery/trackWaybill';
/** The search of the page that opens its puzzle at once, which lists the waybills as `obj.trackData`. */
export const JD_DOMESTIC_TRACK_NEW = 'https://www.jdl.com/waybill/trackNoPinNew';
const CAPTURED = [JD_DOMESTIC_TRACK, JD_DOMESTIC_PROXY, JD_DOMESTIC_TRACK_NEW];
const PAGE = 'https://www.jdl.com/orderSearch/';
const WAYBILL = /^JD(?:\d{13}|[A-Z]\d{12}|[A-Z]{2}\d{11})$/;
const DOMESTIC = /^JD(?:0\d{12}|[JKVX]\d{12}|V[ABCEF]\d{11}|A[PZ]\d{11})$/;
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

/** The last four digits of the recipient's or sender's phone, when the lookup brings them. */
export function jdPhoneDigits(input: Pick<TrackingInput, 'phoneDigits'>): string | undefined {
  const digits = typeof input.phoneDigits === 'string' ? input.phoneDigits.trim() : '';
  return /^\d{4}$/.test(digits) ? digits : undefined;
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

/** How far a scan has the parcel, for scans of one minute: with its sender, collected, or on its way. */
const reach = ({ stage }: CarrierEvent): number => stage === 'registered' ? 0 : stage === 'accepted' ? 1 : 2;

const CENTRE_SCAN = /已(到达|离开)【([^】]+)】/;
/** JD dates scans to the minute and can list a centre's departure before its arrival there: of the two, the departure is newer. */
function leavesAfterArriving(newestFirst: CarrierEvent[]) {
  for (let at = 1; at < newestFirst.length; at++) {
    const above = newestFirst[at - 1]!, below = newestFirst[at]!;
    const [, first, centre] = CENTRE_SCAN.exec(above.description!) ?? [], [, second, same] = CENTRE_SCAN.exec(below.description!) ?? [];
    if (first === '到达' && second === '离开' && centre === same && above.time === below.time && above.local_time === below.local_time) {
      newestFirst.splice(at - 1, 2, below, above);
    }
  }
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
  // Scans whose sentence gives only a contact or the recipient: they say nothing of the parcel's progress.
  const contacts = new Set<CarrierEvent>();
  const names = new Map<CarrierEvent, ReturnType<typeof jdDomesticNames>>();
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
      // The sentence is shown whole; the step it words, without the people it names, stages it.
      const description = jdDomesticShown(row.operateMessage);
      const words = jdDomesticWording(row.operateMessage);
      // Wordless rows cannot describe progress. Keep the remaining verified
      // scans, but never present the shortened list as full.
      if (!description) { wordless++; continue; }
      const code = typeof row.state === 'string' || typeof row.state === 'number' ? clean(String(row.state), 40) : '';
      const mapped = code ? jdLogisticsStatus(code, words, description) : undefined;
      const classification = classifyWording(words);
      const site = jdDomesticSite(description);
      const event: CarrierEvent = { description, ...time, ...(site ? { location: site } : {}), ...(code ? { provider_code: code } : {}),
        ...(mapped ? { stage: mapped.stage, stage_source: 'carrier_map' }
          : classification.source !== 'none' ? { stage: classification.stage, stage_source: classification.source } : {}) };
      if (!words) contacts.add(event);
      names.set(event, jdDomesticNames(description));
      events.push(event);
    }
  }
  // A contact alone tells no step: without another scan the history says nothing of the parcel.
  if (events.every(event => contacts.has(event) && !event.stage)) throw new IndeterminateError(PROVIDER, 'JD domestic tracking returned a known shipment without scans');
  // The page lists scans oldest first. Explicit instants sort exactly; JD's domestic network keeps
  // mainland China's single clock, so wall clocks without an offset sort as they are.
  // JD can list a parcel's departure before its collection or its packing of the same minute.
  if (events.every(event => event.time)) events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!) || reach(b) - reach(a));
  else if (events.every(event => event.local_time)) events.sort((a, b) => b.local_time!.localeCompare(a.local_time!) || reach(b) - reach(a));
  leavesAfterArriving(events);
  const seen = new Set<string>();
  const unique = events.filter(event => { const key = JSON.stringify(event); if (seen.has(key)) return false; seen.add(key); return true; });
  const kept = unique.slice(0, 100), latest = kept.find(event => event.stage || !contacts.has(event)) ?? kept[0]!;
  const words = jdDomesticWording(latest.description);
  const coded = latest.provider_code ? jdLogisticsStatus(latest.provider_code, words, latest.description) : undefined;
  const classification = classifyWording(words);
  const named = (key: 'signer' | 'receiver' | 'address', from: readonly CarrierEvent[] = kept) => from.map(event => names.get(event)?.[key]).find(Boolean);
  // Who signed before the parcel moved on or went out again signed for an earlier leg.
  const signer = latest.stage === 'delivered'
    ? named('signer', sinceLastRound(kept).filter(event => event.stage === 'delivered')) : undefined;
  // The service point the arrival of this wait names, also once the parcel was collected there.
  const earlier = latest.stage === 'delivered' ? kept.slice(kept.indexOf(latest) + 1) : kept;
  const waited = latest.stage === 'ready_for_pickup' || (latest.stage === 'delivered' && lastMovement(earlier) === 'ready_for_pickup');
  const point = waited ? sinceLastRound(earlier).find(event => event.stage === 'ready_for_pickup' && event.location)?.location : undefined;
  const receiver = clean(item.receiverName, 120) || named('receiver'), address = named('address');
  return { status: coded?.status ?? (classification.source !== 'none' ? languageStageStatus(classification.stage) : 'unknown'),
    ...(latest.stage ? { current_stage: latest.stage, current_stage_source: latest.stage_source } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(signer ? { signed_by: signer } : {}), ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}),
    ...(point ? { pickup_point: point } : {}), ...roundCourierFields(kept),
    ...(wordless || unique.length > kept.length ? { history_truncated: true } : {}), events: kept };
}

/** The page asked for the last four digits of a phone, as it does even for a number JD never issued. */
const phoneAsked = () => new IndeterminateError(PROVIDER, 'JD Logistics shows this waybill only with the last four digits of the recipient’s or sender’s phone',
  { reason: 'phone_required' });

/** The page showed nothing for the digits it was given. */
const digitsRefused = () => new InputRequiredError(PROVIDER, 'phoneDigits',
  'JD Logistics shows nothing for this waybill with these phone digits: they are the last four of the recipient’s or sender’s phone', { reason: 'phone_digits_mismatch' });

/** How long the page's demand for phone digits, or its refusal of some, stands without a browser read. */
export const JD_PHONE_REST_MS = 24 * 3_600_000;
/** The most answers kept; the oldest goes first. */
const PHONE_RESTS_KEPT = 10_000;
/** Names the page's demand among the answers kept: it is made of every guest, whatever the waybill. */
const EVERY_GUEST = 'every guest';

/**
 * Until when the page's answers about phone digits are given again without a browser read, by `serviceTag`. The page
 * asks every guest for them, even about a number JD never issued, and each read costs the reader a session and a puzzle
 * before the digits or another source can be asked: once it asked them of one waybill, every waybill without digits gets
 * that answer, and the first lookup after the rest reads the page again. Digits the page refused rest by the tag of the
 * waybill and them. A restart forgets both unless the host keeps adapters' holds (`keepAdapterHolds`), whose store then
 * holds no tracking number and no digits; a waybill that shares a tag waits that rest out.
 */
const phoneRests = new Map<string, number>();
const phoneHolds = new HoldKind('jd-logistics-phone-asked', rest);

/** JD's page did not load in the browser's time for it: nothing was asked yet, neither the search nor its puzzle. */
class PageNotLoadedError extends TransportError {
  constructor() { super(PROVIDER, 'JD domestic page did not load in the browser service'); }
}
/**
 * The time a second load needs to be worth it: the browser stops about five seconds before the lookup's time is over, and
 * a page that loads takes 11 to 18 seconds to its answer.
 */
const SECOND_LOAD_MS = 20_000;

function rest(tag: string, until: number): void {
  phoneRests.delete(tag);
  phoneRests.set(tag, Math.min(until, Date.now() + JD_PHONE_REST_MS));
  if (phoneRests.size > PHONE_RESTS_KEPT) phoneRests.delete(phoneRests.keys().next().value!);
}

/**
 * The domestic page's answer, without a browser read while the page asks every guest for phone digits or has refused these.
 * JD's page now and then hangs for the 20 seconds the browser gives it, and loads at the next try: it is opened once more
 * when the lookup has the time.
 */
export async function jdDomesticLookup(trawl: TrawlClient, number: string, signal: AbortSignal, remainingMs: number,
  digits?: string): Promise<CarrierResult> {
  const tag = serviceTag(digits ? `${number} ${digits}` : EVERY_GUEST);
  if ((phoneRests.get(tag) ?? 0) > Date.now()) throw digits ? digitsRefused() : phoneAsked();
  const started = Date.now();
  try {
    return await jdDomesticBrowser(trawl, number, signal, remainingMs, digits).catch((error: unknown) => {
      const left = remainingMs - (Date.now() - started);
      if (!(error instanceof PageNotLoadedError) || left < SECOND_LOAD_MS) throw error;
      return jdDomesticBrowser(trawl, number, signal, left, digits);
    });
  } catch (error) {
    if (error instanceof InputRequiredError || (!digits && error instanceof IndeterminateError && error.reason === 'phone_required')) {
      const until = Date.now() + JD_PHONE_REST_MS;
      rest(tag, until);
      phoneHolds.save(tag, until);
    }
    throw error;
  }
}

/** The search's verdict on the digits it was sent: it shows no waybill, and says so of this one. Its code is then 0, or 1 as beside a history. */
function refusesDigits(payload: unknown, number: string): boolean {
  const obj = isRecord(payload) && (payload.code === 0 || payload.code === 1) && isRecord(payload.obj) ? payload.obj : null;
  if (!obj || obj.allNotPassedByNoData === true || (Array.isArray(obj.trackData) && obj.trackData.length)) return false;
  return Array.isArray(obj.notPassedCodes) && obj.notPassedCodes.includes(number)
    || Array.isArray(obj.passedCodes) && !obj.passedCodes.length;
}

/**
 * The page read in the browser service. The digits travel in the address's fragment, which no request carries, and the
 * service types them into the page's own dialog when it opens.
 */
export async function jdDomesticBrowser(trawl: TrawlClient, number: string, signal: AbortSignal, remainingMs: number,
  digits?: string): Promise<CarrierResult> {
  const timeoutMs = Math.min(40_000, Math.floor(remainingMs - 2000));
  if (timeoutMs < 5000) throw new BudgetExceededError(PROVIDER, remainingMs);
  const page = await trawl.scrape({ url: `${jdDomesticUrl(number)}${digits ? `#trawl-phone-digits=${digits}` : ''}`, skipHttp: true, maxTier: 3,
    captureResponses: CAPTURED, maxTimeout: timeoutMs, settleTimeout: timeoutMs },
  { provider: PROVIDER, timeoutMs, signal, requireSolved: false, captureWindow: 'last', maxBytes: 2_000_000 }).catch((error: unknown) => {
    // The request to the browser service carries the digits in its address.
    if (digits && error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
    if (digits && error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
    throw error;
  });
  signal.throwIfAborted();
  const rows = page.capturedResponses.filter(row => CAPTURED.includes(row.url));
  const response = rows.at(-1);
  if (!response) {
    const marker = page.capturedResponses.filter(row => row.url === PAGE).at(-1);
    // Out of time before the page came: it hung, as one the browser gave up on. No answer of JD's was cut short.
    if (marker?.error === 'jd-domestic-budget') throw marker.status ? new BudgetExceededError(PROVIDER, remainingMs) : new PageNotLoadedError();
    if (marker?.status === 429 || page.statusCode === 429) throw new RateLimitedError(PROVIDER);
    if (marker?.status === 403 || page.statusCode === 403) throw new ChallengeError(PROVIDER);
    // The page asks for the last four digits of the recipient's or sender's phone, even for a number JD never issued:
    // the guest search says nothing about the parcel without them.
    if (marker?.error === 'jd-domestic-phone_required') throw phoneAsked();
    if (marker?.error === 'jd-domestic-navigation' && !marker.status) throw new PageNotLoadedError();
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
  if (response.phoneDigitsSubmitted && refusesDigits(payload, number)) throw digitsRefused();
  return parseJdDomestic(payload, number);
}
