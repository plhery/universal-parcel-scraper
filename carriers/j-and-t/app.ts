/**
 * J&T Express Indonesia through the tracking router of its consumer app.
 *
 * One signed form request asks for one waybill. The reply binds every scan to
 * the waybill it was asked about; anything else is refused as a schema error.
 * The scan code, its English label, the scan clock, the scanning town and the
 * customer sentence are projected, with who took the parcel, a round's courier
 * and their phone, a hold's note and the scanning facility's coordinates. The
 * sender, the facility's phone and proof-of-delivery links are not. The scan
 * network's code and name are read only to recognize the router's own system
 * network, whose scans name no place.
 */
import { createHash } from 'node:crypto';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  CarrierError, ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError,
  UpstreamHttpError, UpstreamNetworkError,
} from '../../core/errors/index.js';
import { eventPoint, type CarrierEvent, type CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { THAI_WAYBILL } from './number.js';
import { jntCodeStatus } from './status.js';

export const JNT_ROUTER = 'https://customerapp.jntexpress.id/jandt-app-ifd-web/router.do';
const PROVIDER = 'j-and-t';
const METHOD = 'order.massOrderTrack';
/** The app release whose request this mirrors. J&T's routers answer code 490 to app versions they no longer serve. */
const APP_VERSION = 'V3.28.0';
const MAX_BYTES = 2_000_000;
// Shared request-signing secret of the J&T Indonesia app, distributed with the maintainer's approval.
export const JNT_SIGNING_SECRET = 'j&t2023app!@#';

/**
 * Prefixes J&T Indonesia issues: JD, JO, JX and JY waybills read back from the
 * router, and JP named by its help centre. Only these can be missing here.
 */
const INDONESIAN_WAYBILL = /^J[DOPXY]\d{10}$/;
/** Shapes the router is asked about: Indonesia's own, and the J&T shapes other networks share with it. */
const ACCEPTED = /^(?:J[A-Z]\d{10}|JT\d{13}|\d{12})$/;

/**
 * A departure names the next stop's town in its scan fields, not the place the
 * parcel leaves, and a confirmed return the town the parcel goes back to.
 */
const DEPARTURE = '50';
const RETURN_CONFIRMED = '176';
/**
 * The router's own network (code SISTEM01, name DP_AUTO) files automatic holds
 * under its registered town, which says nothing about where the parcel is.
 */
const SYSTEM_NETWORK_CODE = /^SISTEM/i;
const SYSTEM_NETWORK_NAME = /_AUTO$/i;
/** A delivery sentence and who took the parcel. */
const DELIVERED_TO = /^Package has been delivered to (\S.*)$/;
/** A round's sentence, which names its courier, with their phone as `describe` adds it. */
const BROUGHT_BY = /^Package will be delivered to your address by (\S.*?)(?: \((\+?\d[\d\s-]{5,30})\))?$/;
/** The staff code some rounds write after the courier's name: letters and digits in one. */
const STAFF_CODE = /\s+[A-Z]{1,4}\d{4,}$/;
/** A facility the router names in a sentence, after its town. */
const FACILITY = /\b(?:Drop Point|Drop Center|Transit Center)\b/;
/** The codes of a round out for delivery and of a hold, whose fields add the courier's phone and a note. */
const ROUND = '94';
const HOLD = '110';
/** A link, such as a picture's. */
const LINK = /(?:https?:\/\/|www\.)\S+/giu;

export function normalizeJntNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!ACCEPTED.test(number) && !THAI_WAYBILL.test(number)) throw new InvalidInputError(PROVIDER, 'J&T Indonesia needs a J&T waybill number');
  return number;
}

/** The waybill shapes J&T Indonesia issues: the only ones whose absence the router can establish. */
export function indonesianJntNumber(raw: string): string {
  const number = normalizeJntNumber(raw);
  if (!INDONESIAN_WAYBILL.test(number)) throw new InvalidInputError(PROVIDER, 'J&T Indonesia does not issue this waybill shape');
  return number;
}

export function jntSign(number: string, time: string, secret: string): string {
  return createHash('md5').update(`interface:${METHOD},time:${time},billCodes:${number},secretKey:${secret}`).digest('hex');
}

function invalid(message = 'J&T returned an invalid tracking reply'): never {
  throw new SchemaError(PROVIDER, message);
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) invalid('J&T returned an invalid scan time');
  return value;
}

/** The scan's wall clock. UTC only validates the calendar: the router gives no zone, and Indonesia has three. */
function scanClock(value: unknown): string {
  if (!isRecord(value) || !isRecord(value.date) || !isRecord(value.time)) invalid('J&T returned an invalid scan time');
  const { date, time } = value;
  const parsed = DateTime.fromObject({
    year: integer(date.year, 2000, 2100), month: integer(date.month, 1, 12), day: integer(date.day, 1, 31),
    hour: integer(time.hour, 0, 23), minute: integer(time.minute, 0, 59), second: integer(time.second ?? 0, 0, 59),
  }, { zone: 'UTC' });
  if (!parsed.isValid) invalid('J&T returned an invalid scan time');
  return parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

/**
 * The customer sentence as the router writes it, with the phone of the courier
 * it hands a round to and the note of a hold in brackets. A sentence on the
 * parcel going back names its sender, and one of the router's own system
 * network its registered town: the scan's English label takes their place.
 */
function describe(row: Record<string, unknown>, code: string, label: string, system: boolean): string {
  const text = clean(clean(row.customerTracking, 500).replace(LINK, '')).replace(/[,.\s]+$/, '');
  if (!text || /^return/i.test(label) || (system && FACILITY.test(text))) return label;
  const words = /^Package has been delivered to$/.test(text) ? 'Package has been delivered' : text;
  // A hold's note can be a lone figure, the router's own mark.
  const note = code === ROUND ? clean(row.staffContact, 40) : code === HOLD ? clean(clean(row.remark2, 300).replace(LINK, '')) : '';
  return (code === ROUND ? /\d/ : /\p{L}/u).test(note) && !words.includes(note) ? `${words} (${note})` : words;
}

function project(row: unknown, number: string): CarrierEvent {
  if (!isRecord(row)) invalid();
  if (row.billCode !== number) invalid('J&T returned a scan of a different waybill');
  const code = typeof row.code === 'number' && Number.isInteger(row.code) && row.code >= 0 ? String(row.code)
    : typeof row.code === 'string' && /^\d{1,6}$/.test(row.code) ? row.code : invalid('J&T returned an invalid scan code');
  const label = clean(row.status, 100);
  const system = SYSTEM_NETWORK_CODE.test(clean(row.scanNetworkCode, 50)) || SYSTEM_NETWORK_NAME.test(clean(row.scanNetworkName, 100));
  const description = describe(row, code, label, system);
  if (!description) invalid('J&T returned an empty scan');
  // A system scan's town is the network's registered one, not the parcel's.
  const location = code === DEPARTURE || code === RETURN_CONFIRMED || system ? ''
    : [clean(row.scanNetworkCity, 100), clean(row.scanNetworkProvince, 100)].filter(Boolean).join(', ');
  // The coordinates are the scanning facility's, so they go with the town of a scan that names its own.
  const point = location ? eventPoint(row.scanSiteLatitude, row.scanSiteLongitude) : null;
  const mapped = jntCodeStatus(code);
  return { local_time: scanClock(row.scanTime), description, ...(location ? { location } : {}), ...(point ? { point } : {}), provider_code: code,
    ...(mapped ? { stage: mapped.stage, stage_source: 'carrier_map' } : {}) };
}

/** Read one router reply for one waybill. */
export function parseJnt(payload: unknown, raw: string): CarrierResult {
  const number = normalizeJntNumber(raw);
  if (!isRecord(payload)) invalid();
  if (payload.code === 617) throw new ChallengeError(PROVIDER, 'J&T refused the request signature');
  // 490 asks the app to update before it can track; it says nothing about the parcel.
  if (payload.code === 490) throw new TransportError(PROVIDER, 'J&T no longer accepts this app version');
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, 'J&T could not complete the tracking request');
  if (payload.success !== true) invalid();
  // The router sends its data as a JSON document inside a string.
  let data: unknown = payload.data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { invalid(); }
  }
  if (!isRecord(data) || !Array.isArray(data.bills)) invalid();
  const bills: unknown[] = data.bills;
  if (!bills.length) {
    // The router answers the same for any string it does not hold. Only an
    // Indonesian waybill can be missing here; other shapes may live elsewhere.
    if (INDONESIAN_WAYBILL.test(number)) throw new NotFoundError(PROVIDER);
    // The router still answered, so the reason tells it from an outage.
    throw new IndeterminateError(PROVIDER, 'J&T Indonesia does not hold this waybill', { reason: 'portal_not_found' });
  }
  if (bills.length !== 1) invalid('J&T returned several waybills');
  const bill: unknown = bills[0];
  if (!isRecord(bill) || bill.billCode !== number) invalid('J&T returned a different waybill');
  if (!Array.isArray(bill.details)) invalid();
  if (!bill.details.length) throw new IndeterminateError(PROVIDER, 'J&T returned the waybill without scans');

  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of bill.details) {
    const event = project(row, number);
    const identity = JSON.stringify(event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    events.push(event);
  }
  // Scans come newest first. Wall clocks from different zones cannot be
  // sorted, so the router's order stands unless it is plainly reversed.
  if (String(events[0]!.local_time) < String(events.at(-1)!.local_time)) events.reverse();
  // A hold before any other scan is on a parcel J&T has yet to pick up: the pick-up follows it.
  const first = events.at(-1)!;
  if (first.provider_code === HOLD) first.stage = 'registered';
  // Oldest first: from the confirmed return on, the scans are those of the way back.
  let returning = false;
  for (const event of [...events].reverse()) {
    returning ||= event.provider_code === RETURN_CONFIRMED;
    if (returning) Object.assign(event, { ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}), provider_leg: 'return' });
  }
  const current = events[0]!;
  const stage = current.stage as Stage | undefined;
  const signedBy = stage === 'delivered' ? clean(DELIVERED_TO.exec(current.description ?? '')?.[1], 120) : '';
  // Whoever takes a parcel back to its sender is not the recipient's courier.
  const [, courier, phone] = events.filter((event) => event.provider_code === ROUND && !event.provider_leg)
    .map((event) => BROUGHT_BY.exec(event.description ?? '')).find(Boolean) ?? [];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: current.description, last_update: null, last_update_local: current.local_time,
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(courier ? { courier_name: clean(courier, 120).replace(STAFF_CODE, '') } : {}),
    ...(phone ? { courier_phone: phone } : {}),
    events: events.slice(0, 100),
  };
}

export async function readJnt(raw: string, options: {
  fetcher?: typeof fetch; userAgent?: string; signal: AbortSignal; timeoutMs: number;
}): Promise<CarrierResult> {
  const number = normalizeJntNumber(raw);
  const time = String(Date.now());
  const body = new URLSearchParams({ method: METHOD, v: '1.0', format: 'json', sessionid: '',
    data: JSON.stringify({ parameter: JSON.stringify({ billCodes: number, lang: 'en' }) }) }).toString();
  try {
    const { response, bytes } = await fetchBounded(JNT_ROUTER, { method: 'POST', signal: options.signal, body, headers: {
      'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json;charset=utf-8', 'User-Agent': userAgentOf(options.userAgent),
      sign: jntSign(number, time, JNT_SIGNING_SECRET), time, platform: 'Android', version: APP_VERSION, lang: 'en',
    } }, { provider: PROVIDER, maxBytes: MAX_BYTES, timeoutMs: options.timeoutMs, fetcher: options.fetcher, allowHttpStatuses: [401, 403, 404, 410] });
    if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, 'J&T refused the tracking request');
    if ([404, 410].includes(response.status)) throw new TransportError(PROVIDER, 'J&T tracking router is unavailable', { status: response.status });
    const text = decodeText(bytes).trim();
    if (/^</.test(text)) throw new ChallengeError(PROVIDER, 'J&T answered with a web page instead of tracking data');
    if (!text) throw new IndeterminateError(PROVIDER, 'J&T returned an empty reply');
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { invalid(); }
    return parseJnt(payload, number);
  } catch (error) {
    options.signal.throwIfAborted();
    // Transport errors keep the request, whose headers hold the signature and
    // whose body holds the waybill. Keep the failure kind and drop the rest.
    if (error instanceof UpstreamHttpError || error instanceof UpstreamNetworkError) {
      throw new CarrierError(error.kind, PROVIDER, `J&T tracking failed (${error.kind})`, {
        status: error.status, retryAfterMs: error.retryAfterMs, reason: error.reason,
      });
    }
    if (error instanceof CarrierError) throw error;
    throw new TransportError(PROVIDER, 'J&T tracking request failed');
  }
}

