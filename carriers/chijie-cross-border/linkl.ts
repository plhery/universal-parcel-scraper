/**
 * The LinkL (领科) logistics system's guest tracker. Each forwarder on it has its own host, `<tenant>.linkl.com.cn`,
 * whose page `tracking/result.html?nos=<number>` asks `GET /api/whosyourdaddy` for a session key, which comes AES-ECB
 * encrypted under a key sent beside it, then posts the query `{noTypes, nos}` AES-ECB encrypted under that key to
 * `POST /api/lmsservice/lmsWaybill/queryTracks`. The reply `{code, data}` carries in `data` the results encrypted the
 * same way, as base64 of gzip of JSON: one entry per number asked, `{no, waybill, trackItems}`. A tenant brings its
 * host and its status map (`linklStatusMap()` in `linklStatus.ts`); `linklAdapter()` does the rest.
 */
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

export { linklStatusMap, type LinklEntry } from './linklStatus.js';

/** A forwarder's tenant of the system. */
export interface LinklSite {
  readonly carrier: string;
  readonly provider: string;
  /** The tenant's host, such as `https://cjkj.linkl.com.cn`. */
  readonly origin: string;
  /** The tenant's map from `linklStatusMap()`: it stages a waybill's or a row's state code. */
  readonly statusMap: CarrierStatusMap;
}

export const LINKL_KEY_PATH = '/api/whosyourdaddy';
export const LINKL_LOOKUP_PATH = '/api/lmsservice/lmsWaybill/queryTracks';
// The page's number kinds: 0 the waybill, 2 the transfer number a delivering carrier tracks. Its customer references
// (1) and 17TRACK numbers (12) are left out, so an answer names the number asked as the waybill or its transfer.
const NO_TYPES = [0, 2];
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// One number of 5 to 40 letters, digits and hyphens with a digit; the page splits what is typed at commas.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required|acw_sc__v2|aliyun_waf|_waf_/i;
// A delivering carrier's number, as the catalog's hand-offs take one.
const TRANSFER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
// A clock in epoch milliseconds, from 2000 to 2100.
const EPOCH_MS = /^\d{12,13}$/;
// The waybill states the page marks: delivered and exception. Only these outrank the rows.
const MARKED: ReadonlySet<string> = new Set(['delivered', 'exception']);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const sameNumber = (value: unknown) => text(value, 80).toUpperCase().replace(/\s+/gu, '');

/** A tenant's waybill, upper case and without spaces. */
export function normalizeLinklNumber(site: LinklSite, raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(site.carrier, `${site.provider} waybills are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** AES-128-ECB with PKCS#7 padding under a 16-character key, as the page's crypto.js applies it, in base64. */
export function encryptLinkl(plain: string, key: string): string {
  const cipher = createCipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null);
  return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
}

export function decryptLinkl(sealed: string, key: string, carrier = 'linkl'): string {
  try {
    const decipher = createDecipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null);
    return Buffer.concat([decipher.update(Buffer.from(sealed, 'base64')), decipher.final()]).toString('utf8');
  } catch (error) {
    throw new SchemaError(carrier, 'The LinkL tracker returned a reply its key does not open', { cause: error });
  }
}

/** A sealed `data` opened as the page opens it: decrypted, then base64 of gzip of JSON. */
export function openLinklData(sealed: string, key: string, carrier = 'linkl'): unknown {
  try {
    return JSON.parse(gunzipSync(Buffer.from(decryptLinkl(sealed, key, carrier), 'base64')).toString('utf8'));
  } catch (error) {
    if (error instanceof SchemaError) throw error;
    throw new SchemaError(carrier, 'The LinkL tracker returned data that is not its compressed tracking JSON', { cause: error });
  }
}

function instantOf(site: LinklSite, value: unknown): { time: string; key: number } {
  const written = text(value, 20);
  const key = Number(written);
  if (EPOCH_MS.test(written) && key >= Date.UTC(2000, 0, 1) && key < Date.UTC(2100, 0, 1)) return { time: new Date(key).toISOString(), key };
  throw new SchemaError(site.carrier, `${site.provider} returned an invalid row time`);
}

/** The delivering carrier's number for the parcel, unless it is the waybill's own or the one asked. The reply doesn't name that carrier. */
function transferOf(waybill: Record<string, unknown>, asked: string): Pick<CarrierResult, 'delivery_tracking_number'> {
  const transfer = normalizeTrackingNumber(text(waybill.trackNo, 80));
  const own = [asked, sameNumber(waybill.waybillNo)].some((number) => normalizeTrackingNumber(number) === transfer);
  return !own && TRANSFER.test(transfer) ? { delivery_tracking_number: transfer } : {};
}

/**
 * The results opened from the reply, read for the number. The entry is the one whose `no` is the number. An entry
 * with no waybill and no rows is the system's answer for a number it holds no waybill under; a waybill must name the
 * number as its own or as its transfer number.
 */
export function parseLinklResults(site: LinklSite, results: unknown, raw: string): CarrierResult {
  const { carrier, provider, statusMap } = site;
  const number = normalizeLinklNumber(site, raw);
  if (!Array.isArray(results) || !results.every(isRecord)) throw new SchemaError(carrier, `${provider} returned invalid results`);
  const named = results.filter((entry) => sameNumber(entry.no) === number);
  if (named.length !== 1) throw new SchemaError(carrier, `${provider} answered for numbers that are not the one asked`);
  const entry = named[0]!;
  const rows = entry.trackItems ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(carrier, `${provider} returned invalid rows`);
  if (entry.waybill == null) {
    if (!rows.length) throw new NotFoundError(carrier, `${provider} has no waybill under this number`);
    throw new SchemaError(carrier, `${provider} returned rows without their waybill`);
  }
  const waybill = entry.waybill;
  if (!isRecord(waybill) || (sameNumber(waybill.waybillNo) !== number && sameNumber(waybill.trackNo) !== number)) {
    throw new SchemaError(carrier, `${provider} answered with a waybill that is not the one asked`);
  }

  const read: Array<{ event: CarrierEvent; key: number }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(carrier, `${provider} returned an invalid row`);
    const description = text(row.description, 1000);
    if (!description) continue;
    const { time, key } = instantOf(site, row.time);
    const location = text(row.location, 200);
    const code = text(row.status, 10);
    const identity = JSON.stringify([key, description, location]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const mapped = statusMap.stage(code || null, description);
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    read.push({ key, event: { time, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  const transfer = transferOf(waybill, number);
  if (!read.length) throw new NoHistoryError(carrier, undefined, { deliveryTrackingNumber: transfer.delivery_tracking_number });
  // Newest first, as the page lists them; rows of one moment keep the reply's order.
  const events = read.map((item, index) => ({ ...item, index }))
    .sort((a, b) => b.key - a.key || a.index - b.index).map((item) => item.event);
  const latest = events[0]!;
  // The waybill's own state outranks the rows only when it is delivered or an exception, the two the page marks.
  const coded = text(waybill.status, 10);
  const marked = coded ? statusMap.stage(coded, '') : undefined;
  const summary = marked && MARKED.has(marked) ? marked : undefined;
  const lead = leadingScan(events, statusMap);
  const stage = (summary ?? lead?.stage) as Stage | undefined;
  const source = summary ? 'carrier_map' : lead?.stage_source ?? 'carrier_map';
  const recipient = isRecord(waybill.recipient) ? text(waybill.recipient.countryCode, 8).toUpperCase() : '';
  const info = isRecord(waybill.info) ? waybill.info : {};
  const delivered = stage === 'delivered' && EPOCH_MS.test(text(info.deliverTime, 20)) ? instantOf(site, info.deliverTime).time : undefined;
  const estimate = stage !== 'delivered' && EPOCH_MS.test(text(info.estimatedDeliveryAt, 20)) ? instantOf(site, info.estimatedDeliveryAt).time : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    expected_delivery: estimate,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(/^[A-Z]{2}$/.test(recipient) ? { destination_country: recipient } : {}),
    ...transfer,
    events,
  };
}

const headers = (site: LinklSite, userAgent?: string) => ({ Accept: 'application/json, text/javascript, */*', appType: 'TRACKING-PC',
  'Content-Type': 'application/json', Referer: `${site.origin}/tracking/result.html`, 'User-Agent': userAgentOf(userAgent) });

/** A reply's JSON envelope; a page in its place is a challenge or a moved lookup, never an answer. */
function envelope(site: LinklSite, response: Response, bytes: Uint8Array, what: string): Record<string, unknown> {
  const { carrier, provider } = site;
  const body = decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '').trim();
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(carrier, `${provider} answered with a browser check`);
  if (response.status !== 200) throw new TransportError(carrier, `${provider} ${what} is unavailable`, { status: response.status });
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(carrier, `${provider} returned a ${what} reply that is not JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(carrier, `${provider} returned an invalid ${what} reply`);
  if (payload.code !== 0) throw new SchemaError(carrier, `${provider} refused the ${what}`);
  return payload;
}

const ALLOWED = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503];

/** One lookup: the session key, then the sealed query, then the reply opened and read for the number. */
async function readLinkl(site: LinklSite, number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { carrier, provider } = site;
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1, Math.floor(deadline - Date.now()));
  const keyReply = await fetchBounded(`${site.origin}${LINKL_KEY_PATH}`, { method: 'GET', signal, headers: headers(site, options.userAgent) },
    { provider: carrier, fetcher: options.fetcher, maxBytes: 16 * 1024, timeoutMs: left(), redirect: 'manual', allowHttpStatuses: ALLOWED });
  const keyed = envelope(site, keyReply.response, keyReply.bytes, 'key request');
  const sealedKey = isRecord(keyed.data) ? keyed.data : {};
  if (typeof sealedKey.k !== 'string' || typeof sealedKey.s !== 'string' || sealedKey.s.length !== 16) {
    throw new SchemaError(carrier, `${provider} returned no session key`);
  }
  const key = decryptLinkl(sealedKey.k, sealedKey.s, carrier);
  if (key.length !== 16) throw new SchemaError(carrier, `${provider} returned an invalid session key`);
  const { response, bytes } = await fetchBounded(`${site.origin}${LINKL_LOOKUP_PATH}`, {
    method: 'POST', signal, headers: headers(site, options.userAgent),
    body: encryptLinkl(JSON.stringify({ noTypes: NO_TYPES, nos: [number] }), key),
  }, { provider: carrier, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: left(), redirect: 'manual', allowHttpStatuses: ALLOWED });
  const payload = envelope(site, response, bytes, 'tracking lookup');
  if (typeof payload.data !== 'string') throw new SchemaError(carrier, `${provider} returned no sealed results`);
  return parseLinklResults(site, openLinklData(payload.data, key, carrier), number);
}

/** A tenant's tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class LinklTracker {
  constructor(private readonly site: LinklSite,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeLinklNumber(this.site, raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readLinkl(this.site, number,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.site.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** A tenant's adapter, with the steps `direct` and `retry`. */
export const linklAdapter = (site: LinklSite): AdapterFactory => (environment) => {
  const tracker = new LinklTracker(site, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: site.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeLinklNumber(site, number))),
  };
};
