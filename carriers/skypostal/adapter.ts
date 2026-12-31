import { createCipheriv, createDecipheriv, createHash, pbkdf2, randomBytes, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { accepted, recognizeFromBrowserLookup, recognizeFromLookup, type AdapterEnvironment, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, carrierErrorKind, ChallengeError, IndeterminateError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError,
  UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { PageRest } from '../../core/runner/pageRest.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { isRecord } from '../../core/types.js';
import { normalizeSkypostalNumber, PROVIDER, readSkypostal, SKYPOSTAL_MAX_BYTES, skypostalSummaryNames } from './parser.js';
import { PRINDEL_MAX_BYTES, prindelPageUrl, readPrindel } from './prindel.js';

/** The gateway the tracking page on tracking.skypostal.com sends its sealed lookups to. */
export const SKYPOSTAL_API = 'https://gtw.skypostal.com/api/secure';
/** The tracking page, which searches for the number in its address once its Turnstile widget holds a token. */
export const skypostalPageUrl = (number: string) => `https://tracking.skypostal.com/?trck_number=${number}&lng_code=ENG`;
// The passphrase the page's script seals every lookup and opens every reply with.
const PAYLOAD_PASSPHRASE = 'c5f033ba89ea2871ae61b2e72b7a4e3693a9080f0ae1b6bbc3c3a6ec3328cdf4'; // gitleaks:allow
// The guest account the page's script names in every lookup, the same for every visitor.
const USER_CODE = '1897';
const USER_KEY = 'aV9Oas6dQJ2PKZ0ROvg0jAEYFvtK65'; // gitleaks:allow
// The address the page reports when its server gave it none.
const CLIENT_ADDRESS = '127.0.0.1';
const PBKDF2_ROUNDS = 100_000;
const REDIRECTS = [301, 302, 303, 307, 308];
// The gateway's own refusal of a request it cannot read, as opposed to a firewall's page.
const GATEWAY_REFUSAL = /^\s*\{\s*"statusCode"\s*:\s*403\b/;
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|captcha/i;
// The numbers Prindel's page finds. The other layouts are of parcels to Brazil.
const PRINDEL_NUMBER = /^SKAMZUS\d{10}$/;
const PRINDEL_MS = 15_000;
const SEALED = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+$/;

const derive = promisify(pbkdf2);

/** `work`, for as long as the lookup is live: key derivation runs off the event loop and cannot be stopped, so an ended lookup stops waiting for it. */
async function whileLive<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let leave!: () => void;
  const left = new Promise<never>((_resolve, reject) => { leave = () => reject(signal.reason); });
  signal.addEventListener('abort', leave, { once: true });
  try {
    return await Promise.race([work, left]);
  } finally {
    signal.removeEventListener('abort', leave);
  }
}

interface SealingKey { readonly salt: Buffer; readonly key: Buffer }

async function sealingKey(passphrase: string): Promise<SealingKey> {
  const salt = randomBytes(16);
  return { salt, key: await derive(passphrase, salt, PBKDF2_ROUNDS, 32, 'sha256') };
}

/** One text sealed under a key, with an IV of its own, as `salt.iv.ciphertext.tag` in unpadded base64url. */
function sealWith({ salt, key }: SealingKey, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const sealed = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [salt, iv, sealed, cipher.getAuthTag()].map((part) => part.toString('base64url')).join('.');
}

/** A text sealed as the page does: AES-256-GCM under a key PBKDF2 derives from the passphrase and a random salt. */
export async function sealSkypostalText(plain: string, passphrase = PAYLOAD_PASSPHRASE): Promise<string> {
  return sealWith(await sealingKey(passphrase), plain);
}

/** The text behind `sealSkypostalText`; throws on anything else. */
export async function openSkypostalText(sealed: string, passphrase = PAYLOAD_PASSPHRASE): Promise<string> {
  if (sealed.length > 4 * SKYPOSTAL_MAX_BYTES || !SEALED.test(sealed)) throw new TypeError('SkyPostal sealed text is four base64url parts');
  const [salt, iv, body, tag] = sealed.split('.').map((part) => Buffer.from(part, 'base64url')) as [Buffer, Buffer, Buffer, Buffer];
  if (salt.length < 8 || salt.length > 64 || iv.length !== 12 || tag.length !== 16) throw new TypeError('SkyPostal sealed text has invalid parts');
  const decipher = createDecipheriv('aes-256-gcm', await derive(passphrase, salt, PBKDF2_ROUNDS, 32, 'sha256'), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

/**
 * The headers and body the page sends for one action: a fresh visitor id,
 * the visitor's details and the guest account sealed under the first half of
 * the id's MD5, and the lookup sealed under the page's passphrase. The page
 * draws a salt for each sealed field; one salt per request, with an IV per
 * field, opens the same way and derives one key instead of five.
 */
export async function skypostalRequest(action: string, search: string | readonly string[], now = new Date()):
  Promise<{ headers: Record<string, string>; body: string }> {
  const guid = randomUUID();
  const visitor = await sealingKey(createHash('md5').update(guid).digest('hex').slice(0, 16));
  const lookup = { action, userInfo: { userCode: sealWith(visitor, USER_CODE), userKey: sealWith(visitor, USER_KEY), appKey: sealWith(visitor, USER_KEY) },
    trackingSearch: search, lngCode: 'ENG' };
  return {
    headers: { 'x-guid': guid, 'x-skpdata': sealWith(visitor, `${guid}|${now.toISOString()}|${CLIENT_ADDRESS}`), 'x-sdata': sealWith(visitor, CLIENT_ADDRESS) },
    body: JSON.stringify({ payload: await sealSkypostalText(JSON.stringify(lookup)) }),
  };
}

/**
 * The rows of the page's summary as the browser service passes it on: the
 * gateway's status and the rows' waybills and numbers, or why there are none.
 */
function browserSummary(summary: unknown): unknown {
  if (!isRecord(summary) || !Number.isInteger(summary.status)) throw new SchemaError(PROVIDER, 'SkyPostal\'s page passed on an invalid summary');
  const status = summary.status as number;
  const retryAfter = retryAfterMs(typeof summary.retryAfter === 'string' ? summary.retryAfter : undefined);
  if ([401, 403, 428].includes(status) || ['challenge-html', 'verification_unfinished'].includes(String(summary.error))) {
    throw new ChallengeError(PROVIDER, 'SkyPostal refused the page\'s summary', { status });
  }
  if (status === 429) throw new RateLimitedError(PROVIDER, retryAfter);
  if (status !== 0 && status !== 200) throw new UpstreamHttpError(PROVIDER, status, retryAfter);
  if (summary.error === 'invalid-reply') throw new SchemaError(PROVIDER, 'SkyPostal returned a summary it did not seal as expected');
  if (status !== 200 || summary.error !== null || !Array.isArray(summary.data)) {
    throw new TransportError(PROVIDER, 'SkyPostal\'s page did not pass on its summary');
  }
  return summary.data;
}

export class SkypostalTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; trawl?: AdapterEnvironment['trawl'] } = {}) {}

  /** One sealed action through the gateway, and its opened reply. */
  private async ask(action: string, search: string | readonly string[], signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    const { headers, body } = await whileLive(skypostalRequest(action, search), signal);
    const { response, bytes } = await fetchBounded(SKYPOSTAL_API, { method: 'POST', signal, headers: {
      Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent), ...headers,
    }, body }, { provider: PROVIDER, timeoutMs, maxBytes: SKYPOSTAL_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher,
      allowHttpStatuses: [...REDIRECTS, 403, 404, 410] });
    if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, 'SkyPostal redirected its tracking lookup');
    // The page reads a missing parcel from a 200 reply; a 404 is a moved route.
    if (response.status === 404 || response.status === 410) throw new TransportError(PROVIDER, 'SkyPostal tracking lookup is unavailable');
    const text = decodeText(bytes);
    if (response.status === 403) {
      if (GATEWAY_REFUSAL.test(text.slice(0, 2_000))) {
        throw new SchemaError(PROVIDER, 'SkyPostal refused the lookup as no longer sealed the way its page seals it', { status: 403 });
      }
      throw new ChallengeError(PROVIDER, 'SkyPostal refused the lookup', { status: 403 });
    }
    let envelope: unknown;
    try {
      envelope = JSON.parse(text);
    } catch (cause) {
      if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'SkyPostal answered with a browser check', { cause });
      throw new SchemaError(PROVIDER, 'SkyPostal returned a reply that is not JSON', { cause });
    }
    const sealed = isRecord(envelope) ? envelope.payload : undefined;
    if (typeof sealed !== 'string') throw new SchemaError(PROVIDER, 'SkyPostal returned a reply without its sealed payload');
    const opened = await whileLive(openSkypostalText(sealed).catch((cause: unknown) => {
      throw new SchemaError(PROVIDER, 'SkyPostal returned a payload it did not seal as expected', { cause });
    }), signal);
    try {
      return JSON.parse(opened);
    } catch (cause) {
      throw new SchemaError(PROVIDER, 'SkyPostal sealed a reply that is not JSON', { cause });
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeSkypostalNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = Date.now() + timeoutMs;
      const left = () => Math.max(1, Math.floor(deadline - Date.now()));
      const reading = readSkypostal(await this.ask('asyncSingleTracking', number, signal, left()), number);
      if (reading.named) return reading.result;
      // Scans so far carry only SkyPostal's own label: the page's summary view
      // names the shipment's external number. It takes several seconds.
      if (skypostalSummaryNames(await this.ask('shipmentSearchMultipleSkp', [number], signal, left()), number, reading.waybill)) {
        return reading.result;
      }
      throw new IndeterminateError(PROVIDER, 'SkyPostal answered for another shipment');
    };
    // The gateway's firewall turns away a lookup without the page's Turnstile token, so with a browser service, whose
    // page earns one, the plain request is left out. Prindel's open page shows a parcel it has in Colombia before that.
    const challenged = (error: unknown) => carrierErrorKind(error) === 'challenge';
    return runSteps({ carrier: 'skypostal', budgetMs: context.budgetMs ?? (this.options.trawl ? 90_000 : 30_000), signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', enabled: !this.options.trawl, run: ({ signal, remainingMs }) => read(signal, remainingMs) },
      { id: 'prindel', enabled: PRINDEL_NUMBER.test(number), recovers: challenged, run: async ({ signal, remainingMs, previousError }) => {
        try {
          return await this.prindel(number, signal, this.options.trawl ? Math.min(PRINDEL_MS, remainingMs) : remainingMs);
        } catch (error) {
          // A parcel Prindel does not have, or no answer from its site, says nothing of SkyPostal's: its refusal stands,
          // or its page is still to be asked.
          if (!['not_found', 'rate_limited', 'challenge'].includes(carrierErrorKind(error) ?? '')) throw error;
          if (previousError instanceof Error) throw previousError;
          throw new IndeterminateError(PROVIDER, 'Prindel does not tell the parcel, which leaves it to SkyPostal\'s page', { cause: error });
        }
      } },
      { id: 'trawl', enabled: !!this.options.trawl, recovers: () => true,
        run: ({ signal, remainingMs }) => this.browser(number, signal, remainingMs) },
    ]);
  }

  /** The parcel's steps in Colombia, from the page of the courier that delivers there. */
  private async prindel(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(prindelPageUrl(number), { signal, headers: {
      Accept: 'text/html', 'Accept-Language': 'es-CO,es;q=0.9', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: PRINDEL_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 403, 404, 410] });
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'Prindel refused the lookup', { status: 403 });
    if (response.status !== 200) throw new TransportError(PROVIDER, 'Prindel\'s tracking page is unavailable', { status: response.status });
    return readPrindel(decodeText(bytes), number);
  }

  /** `readPage`, unless the page's check refused the browser service's last reads. */
  async browser(raw: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    return new PageRest('skypostal', this.options.trawl).read(PROVIDER, () => this.readPage(raw, signal, remainingMs));
  }

  /** The tracking page in the browser service, its Search, and the reply to that lookup, opened and cut to the fields read here. */
  private async readPage(raw: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    const trawl = this.options.trawl;
    if (!trawl) throw new ChallengeError(PROVIDER, 'SkyPostal needs the browser tracking service');
    const number = normalizeSkypostalNumber(raw);
    const url = skypostalPageUrl(number);
    const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1000, Math.floor(remainingMs / 10)));
    const timeoutMs = Math.floor(Math.min(60_000, remainingMs - allowance));
    if (timeoutMs < 8000) throw new BudgetExceededError(PROVIDER, remainingMs);
    try {
      const page = await trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs, captureResponses: [SKYPOSTAL_API],
        settleTimeout: timeoutMs }, { provider: PROVIDER, timeoutMs, signal, fetcher: this.options.fetcher, maxBytes: 4 * SKYPOSTAL_MAX_BYTES,
        requireSolved: false, captureWindow: 'last' });
      signal.throwIfAborted();
      if (page.url !== url) throw new SchemaError(PROVIDER, 'SkyPostal left its tracking page');
      const replies = page.capturedResponses.filter((row) => row.url === SKYPOSTAL_API);
      if (replies.length > 3) throw new SchemaError(PROVIDER, 'SkyPostal returned too many tracking replies');
      if (replies.some((row) => row.trackingNumberSubmitted !== number)) throw new SchemaError(PROVIDER, 'SkyPostal did not bind the whole tracking request');
      const row = replies.at(-1);
      if (row) {
        if ([401, 403, 428].includes(row.status) || row.error === 'challenge-html') {
          throw new ChallengeError(PROVIDER, 'SkyPostal refused the page\'s lookup', { status: row.status });
        }
        const retryAfter = retryAfterMs(Object.entries(row.headers).find(([key]) => key.toLowerCase() === 'retry-after')?.[1]);
        if (row.status === 429) throw new RateLimitedError(PROVIDER, retryAfter);
        if ([0, 404, 410].includes(row.status)) throw new TransportError(PROVIDER, 'SkyPostal tracking lookup is unavailable', { status: row.status });
        if (row.status !== 200) throw new UpstreamHttpError(PROVIDER, row.status, retryAfter);
        if (row.error === 'invalid-reply') throw new SchemaError(PROVIDER, 'SkyPostal returned a payload it did not seal as expected');
        if (row.error || row.truncated || row.base64Encoded || typeof row.body !== 'string'
          || new TextEncoder().encode(row.body).byteLength > SKYPOSTAL_MAX_BYTES) throw new TransportError(PROVIDER, 'SkyPostal returned incomplete tracking data');
        let payload: unknown;
        try { payload = JSON.parse(row.body); } catch (cause) { throw new SchemaError(PROVIDER, 'SkyPostal sealed a reply that is not JSON', { cause }); }
        const reading = readSkypostal(payload, number);
        if (reading.named) return reading.result;
        // The page's summary, which the browser service asks with the widget's next token, names a shipment's external number.
        if (isRecord(payload) && payload.summary !== undefined && skypostalSummaryNames(browserSummary(payload.summary), number, reading.waybill)) {
          return reading.result;
        }
        throw new IndeterminateError(PROVIDER, isRecord(payload) && payload.summary !== undefined ? 'SkyPostal answered for another shipment'
          : 'SkyPostal\'s page answered without naming the number');
      }
      if ([401, 403, 428].includes(page.statusCode)) throw new ChallengeError(PROVIDER, 'SkyPostal refused its tracking page', { status: page.statusCode });
      if (page.statusCode === 429) throw new RateLimitedError(PROVIDER);
      if ([404, 410].includes(page.statusCode)) throw new TransportError(PROVIDER, 'SkyPostal tracking page is unavailable', { status: page.statusCode });
      if (page.statusCode >= 400) throw new UpstreamHttpError(PROVIDER, page.statusCode);
      const timing: unknown = Array.isArray(page.raw.timings) ? page.raw.timings.at(-1) : undefined;
      const reason = isRecord(timing) && typeof timing.reason === 'string' ? timing.reason : '';
      if (['skypostal-runtime', 'skypostal-capture_missing'].includes(reason)) throw new TransportError(PROVIDER, 'SkyPostal could not capture its page\'s reply');
      throw new ChallengeError(PROVIDER, 'SkyPostal did not finish browser verification', { reason: 'verification_unfinished' });
    } catch (error) {
      // The outer browser-service request can contain the input or session state.
      if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
      if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const options = { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent };
  const tracker = new SkypostalTracker({ ...options, trawl: environment.trawl });
  const http = new SkypostalTracker(options);
  return {
    id: 'skypostal', recordsSteps: true, steps: ['direct', 'prindel', 'trawl'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => http.fetch(number, context),
      () => accepted(() => normalizeSkypostalNumber(number))),
    // The firewall turns away the direct request, so the page confirms a number in the browser service.
    // A throttle, a refused number or a broken reply from the HTTP read stands, and the page is not asked.
    recognizeWithBrowser: (number, context, previous) => {
      if (['rate_limited', 'schema', 'invalid_input'].includes(carrierErrorKind(previous) ?? '')) return Promise.reject(previous);
      if (!accepted(() => normalizeSkypostalNumber(number))) return Promise.resolve({ known: false, lastActivityAt: null });
      return recognizeFromBrowserLookup(() => runSteps({ carrier: 'skypostal', budgetMs: context?.budgetMs ?? 20_000, signal: context?.signal,
        recorder: environment.recorder ?? NOOP_RECORDER }, [
        { id: 'trawl', run: ({ signal, remainingMs }) => tracker.browser(number, signal, remainingMs) },
      ]));
    },
  };
};
