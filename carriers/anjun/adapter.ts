import { constants, createPublicKey, publicEncrypt } from 'node:crypto';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, carrierErrorKind, ChallengeError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { budgetWhenOutOfTime, TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlClient } from '../../core/transport/trawl.js';
import { scopedTrawlCookies } from '../../core/transport/trawlPrivate.js';
import { ANJUN_MAX_BYTES, anjunReachedBrazil, normalizeAnjunNumber, parseAnjun, parseAnjunExpress, PROVIDER,
  withAnjunExpressScans } from './parser.js';

/** The lookup the tracking page on anjuntrack.com makes for each number it shows. */
export const ANJUN_API = 'https://trackserver.bailidaming.com/open/website/track';
/** The lookup Anjun Express's tracking page on anjunexpress.com makes, for parcels it carries within Brazil. */
export const ANJUN_EXPRESS_API = 'https://track.anjunexpress.com/track/open/website/query';
/** Anjun Express's tracking page, which a browser opens to pass the firewall's check in front of its lookup. */
export const ANJUN_EXPRESS_PAGE = 'https://track.anjunexpress.com/';
/** The RSA public key in the page's script, the same for every visitor, that its `token` header is encrypted with. */
export const ANJUN_TOKEN_KEY = 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDMpkV/EUX35Lp57YaAJ34DTc7nKfDjzCX/vjAdqI57CQadoMDBzn+BbKkLEbG45D52I1ko2gLMEA/rpY/qQw1+4mvivBAl68q3SUd/c9HnqhZjKGd/fcsLnebMDns0ZeG331q0rNEmwhZB4gGwjzNMLQ1nVt1YSQLosgV4t08P0wIDAQAB'; // gitleaks:allow
const REDIRECTS = [301, 302, 303, 307, 308];
const GONE = [404, 410];
// The second lookup, for Anjun Express's scans the tracker lacks, gets at most this, and half of what is left.
const EXPRESS_MS = 5_000;
const MIN_EXPRESS_MS = 1_000;
// Bot checks the SafeLine firewall in front of the service, or a CDN, could put in place of the reply.
const CHALLENGE = /safeline|已被拦截|_cf_chl_opt|cf-turnstile|<title>\s*Just a moment/i;
const BEIJING_MS = 8 * 60 * 60_000;
// The status SafeLine answers with in place of the reply while its script check has not been passed.
const SAFELINE_CHECK = 468;
// A browser's pass is reused for at most this long, or until its cookies expire or the check comes back.
const PASS_MS = 30 * 60_000;
// The browser gets at most this, and is not opened with less than the minimum; Anjun Express's lookup keeps a second after it.
const BROWSER_MS = 30_000;
const MIN_BROWSER_MS = 10_000;

const tokenKey = createPublicKey({ key: Buffer.from(ANJUN_TOKEN_KEY, 'base64'), format: 'der', type: 'spki' });

/** The time in Beijing, as the token carries it: `yyyy-MM-dd HH:mm:ss`. */
export function anjunClock(now: number): string {
  return new Date(now + BEIJING_MS).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * The page's `token` header: the time in Beijing, encrypted with the page's
 * key and padding in base64. The service refuses a token more than a few
 * minutes off its own clock.
 */
export function anjunToken(now = Date.now()): string {
  return publicEncrypt({ key: tokenKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(anjunClock(now))).toString('base64');
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Anjun answered with a browser check', { cause });
    throw new SchemaError(PROVIDER, 'Anjun returned a reply that is not JSON', { cause });
  }
}

/**
 * The cookies and browser identity that passed SafeLine's check, which Anjun Express's lookups then send,
 * and the browser opening one, which lookups that meet the check meanwhile wait for.
 */
export interface AnjunExpressPass { current?: { cookie: string; userAgent: string; until: number }; opening?: Promise<void> }

/** The promise's outcome, or the signal's reason once it aborts first. */
async function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let leave!: () => void;
  const left = new Promise<never>((_resolve, reject) => { leave = () => reject(signal.reason as Error); });
  signal.addEventListener('abort', leave, { once: true });
  try { return await Promise.race([promise, left]); } finally { signal.removeEventListener('abort', leave); }
}

export class AnjunTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; now?: () => number;
    trawl?: TrawlClient | null; pass?: AnjunExpressPass } = {}) {
    this.pass = options.pass ?? {};
  }

  private readonly pass: AnjunExpressPass;

  /** The pass while it lasts. */
  private valid(): AnjunExpressPass['current'] {
    const pass = this.pass.current;
    return pass && pass.until > (this.options.now?.() ?? Date.now()) ? pass : undefined;
  }

  /**
   * A pass of SafeLine's check: the one a browser another lookup opened is getting, else this lookup's own,
   * also when that browser failed.
   */
  private async unlock(signal: AbortSignal, remainingMs: number): Promise<void> {
    const started = performance.now();
    const opening = this.pass.opening;
    if (opening && await until(opening.then(() => true, () => false), signal) && this.valid()) return;
    const own = this.open(signal, remainingMs - (performance.now() - started));
    this.pass.opening = own;
    try {
      await own;
    } finally {
      if (this.pass.opening === own) this.pass.opening = undefined;
    }
  }

  /**
   * Opens Anjun Express's page in the browser service, whose script passes SafeLine's check, and keeps the
   * cookies it was given for that host with the browser's user agent. The page holds no number.
   */
  private async open(signal: AbortSignal, remainingMs: number): Promise<void> {
    const timeoutMs = Math.floor(Math.min(BROWSER_MS, remainingMs - TRAWL_TRANSPORT_ALLOWANCE_MS - MIN_EXPRESS_MS));
    if (timeoutMs < MIN_BROWSER_MS) throw new BudgetExceededError(PROVIDER, remainingMs);
    const page = await this.options.trawl!.scrape({ url: ANJUN_EXPRESS_PAGE, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
      contentWaitForSelector: '#app, input', settleTimeout: 3_000 }, { provider: PROVIDER, signal, timeoutMs, fetcher: this.options.fetcher,
      // The page the check leaves behind keeps its status; the cookies are what count.
      requireSolved: false, allowHttpStatuses: [SAFELINE_CHECK] }).catch(budgetWhenOutOfTime(PROVIDER, remainingMs));
    signal.throwIfAborted();
    const cookies = scopedTrawlCookies(page.cookies, ['track.anjunexpress.com', 'anjunexpress.com'], ANJUN_EXPRESS_API);
    if (!cookies.some(({ name }) => typeof name === 'string' && name.startsWith('sl-'))) {
      throw new ChallengeError(PROVIDER, 'The browser did not pass Anjun Express\'s firewall check', { status: page.statusCode });
    }
    const now = this.options.now?.() ?? Date.now();
    const expiries = cookies.flatMap(({ expires }) => (typeof expires === 'number' && expires > 0 ? [expires * 1_000] : []));
    const userAgent = page.userAgent && page.userAgent.length <= 1_024 && !/[\r\n]/.test(page.userAgent) ? page.userAgent : userAgentOf(this.options.userAgent);
    this.pass.current = { cookie: cookies.map(({ name, value }) => `${String(name)}=${String(value)}`).join('; '), userAgent,
      until: Math.min(now + PASS_MS, ...expiries) };
  }

  /** `withExpressScans: false` leaves out the second lookup that adds Anjun Express's scans, as recognition does. */
  async fetch(raw: string, context: TrackingContext = {}, { withExpressScans = true }: { withExpressScans?: boolean } = {}): Promise<CarrierResult> {
    const number = normalizeAnjunNumber(raw);
    // Whether Anjun Express answered with the firewall's check, which a browser passes, rather than refusing the token.
    let checked = false;
    // The tracker's own answer, which stands when Anjun Express, once asked, has no scans either.
    let trackerError: unknown;
    const readTracker = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(`${ANJUN_API}?trackNo=${encodeURIComponent(number)}`, { method: 'GET', signal, headers: {
        Accept: 'application/json, text/plain, */*', token: anjunToken(this.options.now?.()), 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: ANJUN_MAX_BYTES, redirect: 'manual',
        fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, ...GONE, 403, SAFELINE_CHECK] });
      if (REDIRECTS.includes(response.status) || GONE.includes(response.status)) {
        throw new TransportError(PROVIDER, 'Anjun tracking lookup is unavailable', { status: response.status });
      }
      if (response.status === SAFELINE_CHECK) throw new ChallengeError(PROVIDER, 'Anjun answered with its firewall\'s browser check', { status: SAFELINE_CHECK });
      // An empty 403 refuses the token: a host clock minutes off, or a key the page no longer uses.
      if (response.status === 403) throw new ChallengeError(PROVIDER, 'Anjun refused the lookup', { status: 403 });
      return parseAnjun(json(decodeText(bytes)), number);
    };
    // Anjun Express's page asks its own service, with the same token, for the one number.
    // A browser's pass of SafeLine's check goes with it while it lasts.
    const askExpress = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const pass = this.valid();
      const { response, bytes } = await fetchBounded(ANJUN_EXPRESS_API, { method: 'POST', signal, headers: {
        Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', 'Accept-Language': 'pu',
        token: anjunToken(this.options.now?.()), 'User-Agent': pass?.userAgent ?? userAgentOf(this.options.userAgent),
        ...(pass ? { Cookie: pass.cookie } : {}),
      }, body: JSON.stringify({ trackNos: number }) }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        maxBytes: ANJUN_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher,
        allowHttpStatuses: [...REDIRECTS, ...GONE, 403, SAFELINE_CHECK] });
      if (REDIRECTS.includes(response.status) || GONE.includes(response.status)) {
        throw new TransportError(PROVIDER, 'Anjun Express tracking lookup is unavailable', { status: response.status });
      }
      if (response.status === 403) throw new ChallengeError(PROVIDER, 'Anjun Express refused the lookup', { status: 403 });
      if (response.status === SAFELINE_CHECK) {
        checked = true;
        if (pass && this.pass.current === pass) this.pass.current = undefined;
        throw new ChallengeError(PROVIDER, 'Anjun Express answered with its firewall\'s browser check', { status: SAFELINE_CHECK });
      }
      return parseAnjunExpress(json(decodeText(bytes)), number);
    };
    const readBrazil = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      try {
        return await askExpress(signal, timeoutMs);
      } catch (error) {
        // It cannot tell a number it does not know from one with no scans: the tracker's answer stands.
        if (error instanceof NoHistoryError) throw trackerError;
        throw error;
      }
    };
    // With the browser service, a check in the way is passed once and Anjun Express asked again.
    const unlocked = async (signal: AbortSignal, remainingMs: number, read: (signal: AbortSignal, timeoutMs: number) => Promise<CarrierResult>) => {
      const started = performance.now();
      await this.unlock(signal, remainingMs);
      return read(signal, remainingMs - (performance.now() - started));
    };
    // The tracker leaves out the flight's arrival in Brazil and the customs clearance, which Anjun Express's page
    // lists: once a parcel has reached Brazil, Anjun Express is asked too, within a share of what is left of the
    // budget, and adds the scans the tracker lacks. Its failure leaves the tracker's answer as it is.
    const read = async (signal: AbortSignal, remainingMs: number, timeoutMs: number): Promise<CarrierResult> => {
      const started = performance.now();
      const result = await readTracker(signal, timeoutMs);
      const remaining = () => remainingMs - (performance.now() - started);
      const left = Math.min(EXPRESS_MS, Math.floor(remaining() / 2));
      if (!withExpressScans || left < MIN_EXPRESS_MS || !anjunReachedBrazil(result)) return result;
      try {
        return withAnjunExpressScans(result, await askExpress(signal, left));
      } catch (error) {
        if (context.signal?.aborted) throw error;
        // The check is passed here too when the browser fits in what is left, beside a share for the tracker's answer.
        if (!checked || !this.options.trawl || remaining() < TRAWL_TRANSPORT_ALLOWANCE_MS + MIN_BROWSER_MS + 2 * EXPRESS_MS) return result;
      }
      try {
        return withAnjunExpressScans(result, await unlocked(signal, remaining() - EXPRESS_MS,
          (signal, timeoutMs) => askExpress(signal, Math.min(EXPRESS_MS, timeoutMs))));
      } catch (error) {
        if (context.signal?.aborted) throw error;
        return result;
      }
    };
    // A lookup that fails to reach Anjun, or hangs, gets one more try: the first gets half of the budget.
    // A number the tracker does not know, or knows with no scans, is asked of Anjun Express, which
    // carries parcels within Brazil that the tracker never sees.
    // Anjun Express's lookup answered with SafeLine's check is asked again once the browser service has passed it.
    return runSteps({ carrier: 'anjun', budgetMs: context.budgetMs ?? (this.options.trawl ? 60_000 : 20_000), signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, remainingMs, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs, remainingMs)),
      { id: 'brazil', recovers: (error) => error instanceof NotFoundError || error instanceof NoHistoryError,
        run: ({ signal, remainingMs, previousError }) => {
          trackerError = previousError;
          return readBrazil(signal, remainingMs);
        } },
      { id: 'trawl', enabled: Boolean(this.options.trawl), recovers: (error) => checked && carrierErrorKind(error) === 'challenge',
        run: ({ signal, remainingMs }) => unlocked(signal, remainingMs, readBrazil) },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  // Recognition opens no browser, and sends a pass the tracker's browser got while it lasts.
  const pass: AnjunExpressPass = {};
  const options = { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent, pass };
  const tracker = new AnjunTracker({ ...options, trawl: environment.trawl });
  const http = new AnjunTracker(options);
  return {
    id: 'anjun', recordsSteps: true, steps: ['direct', 'retry', 'brazil', 'trawl'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => http.fetch(number, context, { withExpressScans: false }),
      () => accepted(() => normalizeAnjunNumber(number))),
  };
};
