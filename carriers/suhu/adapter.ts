import { gunzipSync } from 'node:zlib';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, isNetworkFailure } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { trustingExpiredCertificate } from '../../core/transport/expiredCertificate.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeSuhuNumber, parseSuhu, parseSuhuNonce, PROVIDER, SUHU_MAX_BYTES, SUHU_PAGE_MAX_BYTES } from './parser.js';

/** The home page, whose tracking form posts the number with a nonce. */
export const SUHU_PAGE = 'https://www.suhusupplychain.com/';
/** The WordPress endpoint that form posts to. */
export const SUHU_API = 'https://www.suhusupplychain.com/wp-admin/admin-ajax.php';
/** The tracking plugin's action. */
export const SUHU_ACTION = 'suhu_get_tracking_info';
const REDIRECTS = [301, 302, 303, 307, 308];
// WordPress gives visitors without an account one nonce for at least twelve hours; it is read again after an hour.
const NONCE_KEPT_MS = 60 * 60_000;
// What the lookup gives back for a nonce WordPress refuses.
const REFUSED = Symbol('refused nonce');
// The tracking action answers after eight to thirteen seconds, and the home page takes up to six more.
const DEFAULT_BUDGET_MS = 30_000;
const FIRST_TRY_MS = 20_000;
// A busy answer is asked again only when the tracking action still has time to answer.
const BUSY_RETRY_MS = 10_000;
const busy = (error: unknown): error is IndeterminateError => error instanceof IndeterminateError && error.reason === 'carrier_unavailable';
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|challenge-platform|<title>\s*(?:Just a moment|Attention Required|Access denied)/i;

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Suhu Express answered with a browser check', { cause });
    throw new SchemaError(PROVIDER, 'Suhu Express returned a reply that is not JSON', { cause });
  }
}

/**
 * The certificate www.suhusupplychain.com still sends past its expiry, DigiCert's for the host, by its SHA-256
 * fingerprint. A renewed certificate verifies as usual and needs no change here.
 */
const SERVED_CERTIFICATE = { host: 'www.suhusupplychain.com',
  fingerprint256: 'A4:67:12:59:9F:F2:EE:7A:8C:FF:96:E4:57:54:3A:75:D2:DC:5A:B0:DE:F2:D8:9A:54:D5:25:97:65:A7:DC:54' };
const trustingServed = trustingExpiredCertificate(SERVED_CERTIFICATE);

/**
 * The home page's bytes, inflated when they come gzipped as asked. Sent plain, the page trickles in
 * for longer than a lookup's budget; a fetcher that inflates replies itself passes the page on as it is.
 */
export function inflatedSuhuPage(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  try {
    return gunzipSync(bytes, { maxOutputLength: SUHU_PAGE_MAX_BYTES });
  } catch (cause) {
    if ((cause as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE') throw new SchemaError(PROVIDER, 'Suhu Express home page is larger than expected', { cause });
    throw new TransportError(PROVIDER, 'Suhu Express home page arrived damaged', { cause });
  }
}

export class SuhuTracker {
  readonly #fetcher: typeof fetch;
  #nonce: { value: string; readAt: number } | undefined;

  /** The site is read trusting the certificate it still serves past its expiry, over the global fetch or a host's own fetcher. */
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; now?: () => number } = {}) {
    this.#fetcher = trustingServed(options.fetcher);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeSuhuNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = performance.now() + timeoutMs;
      const left = () => Math.max(1, Math.floor(deadline - performance.now()));
      const kept = this.#keptNonce();
      let reply = await this.#lookup(number, kept ?? await this.#pageNonce(signal, left()), signal, left());
      // A kept nonce may have expired: the home page gives the current one.
      if (reply === REFUSED && kept !== undefined) reply = await this.#lookup(number, await this.#pageNonce(signal, left()), signal, left());
      if (reply === REFUSED) throw new IndeterminateError(PROVIDER, 'Suhu Express refused the home page’s nonce', { reason: 'nonce_expired' });
      return parseSuhu(json(reply), number);
    };
    // A read that fails to reach the site, hangs or finds Suhu's system busy gets one more try in what is left.
    // The first gets half of the budget, but at least FIRST_TRY_MS: the tracking action alone takes longer than
    // half of a short budget.
    return runSteps({ carrier: 'suhu', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs, FIRST_TRY_MS)) },
      { id: 'retry', recovers: (error) => isNetworkFailure(error) || busy(error), run: ({ signal, remainingMs, previousError }) => {
        if (busy(previousError) && remainingMs < BUSY_RETRY_MS) throw previousError;
        return read(signal, remainingMs);
      } },
    ]);
  }

  #options(maxBytes: number, allowed: readonly number[], timeoutMs: number) {
    return { provider: PROVIDER, maxBytes, redirect: 'manual' as const, timeoutMs, fetcher: this.#fetcher,
      allowHttpStatuses: [...REDIRECTS, ...allowed] };
  }

  /** The nonce read within the last hour, if any. */
  #keptNonce(): string | undefined {
    const now = (this.options.now ?? Date.now)();
    return this.#nonce && now - this.#nonce.readAt < NONCE_KEPT_MS ? this.#nonce.value : undefined;
  }

  /** The nonce the home page carries now, asked gzipped. */
  async #pageNonce(signal: AbortSignal, timeoutMs: number): Promise<string> {
    this.#nonce = undefined;
    const page = await fetchBounded(SUHU_PAGE, { method: 'GET', signal, headers: {
      Accept: 'text/html,application/xhtml+xml', 'Accept-Encoding': 'gzip', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': userAgentOf(this.options.userAgent),
    } }, this.#options(SUHU_PAGE_MAX_BYTES, [404, 410], timeoutMs));
    if (page.response.status !== 200) throw new TransportError(PROVIDER, 'Suhu Express home page is unavailable');
    const nonce = parseSuhuNonce(decodeText(inflatedSuhuPage(page.bytes)));
    this.#nonce = { value: nonce, readAt: (this.options.now ?? Date.now)() };
    return nonce;
  }

  /** The tracking reply's text for the number, or REFUSED when WordPress refuses the nonce. */
  async #lookup(number: string, nonce: string, signal: AbortSignal, timeoutMs: number): Promise<string | typeof REFUSED> {
    // English wording for the scans; the form's own default is Chinese.
    const { response, bytes } = await fetchBounded(SUHU_API, { method: 'POST', signal, headers: {
      Accept: 'application/json, text/javascript, */*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', Referer: SUHU_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
    }, body: new URLSearchParams({ action: SUHU_ACTION, tracking_numbers: number, language: 'en', nonce }).toString() },
    this.#options(SUHU_MAX_BYTES, [400, 403, 404, 410], timeoutMs));
    const text = decodeText(bytes);
    // WordPress answers a nonce it does not accept with HTTP 403 and `-1`, and
    // an action no plugin registers with HTTP 400 and `0`; a 404 is a moved route.
    if (response.status === 403 && text.trim() === '-1') {
      this.#nonce = undefined;
      return REFUSED;
    }
    if (response.status === 403 && CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Suhu Express answered with a browser check');
    if (response.status !== 200) throw new TransportError(PROVIDER, 'Suhu Express tracking lookup is unavailable', { status: response.status });
    return text;
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SuhuTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'suhu', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSuhuNumber(number))),
  };
};
