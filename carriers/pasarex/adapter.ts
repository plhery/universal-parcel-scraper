import type { AdapterEnvironment, AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, carrierErrorKind, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { HoldKind, serviceTag } from '../../core/runner/holds.js';
import { recoverableByDefault, runSteps, type StepContext } from '../../core/runner/index.js';
import { submitRecaptchaForm, type RecaptchaAudio, type RecaptchaFormOptions, type RecaptchaFormVisit } from '../../core/transport/devtoolsRecaptcha.js';
import { recognizeSpeech, speechRecognitionUrl } from '../../core/transport/speech.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { MAX_BYTES, MAX_PAGE_BYTES, normalizePasarexNumber, parsePasarex, PROVIDER, readPasarexPage } from './parser.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';

export const PASAREX_PAGE = 'https://tracking.pasarex.com/';
export const PASAREX_RESULT = 'https://tracking.pasarex.com/tracking';
/** The longest one browser read may take: the page, its checkbox and pictures, and the form. */
const PASAREX_BROWSER_MS = 60_000;
export const pasarexUrl = (number: string): string => `${PASAREX_PAGE}?${new URLSearchParams({ awb: normalizePasarexNumber(number) })}`;
/** The tracking form's button, which sends the number already in its field. */
const PASAREX_SUBMIT = 'form button[type="submit"]';
/** The longest the Chrome's read may take: the page, its checkbox, up to four audio clips and the form. */
const PASAREX_DEVTOOLS_MS = 75_000;
/** The least a Chrome read needs: the page, its checkbox and one clip. */
const PASAREX_DEVTOOLS_MIN_MS = 40_000;

/** The form's GET with the whole number once and one token, as the browser service's helper binds it. */
export function pasarexFormRequest(address: string, method: string, number: string): boolean {
  if (method !== 'GET') return false;
  let url: URL;
  try { url = new URL(address); } catch { return false; }
  if (url.origin + url.pathname !== PASAREX_RESULT || url.username || url.password || url.hash) return false;
  return [...url.searchParams.keys()].every(key => ['awb', 'old_awb', 'g-recaptcha-response'].includes(key))
    && url.searchParams.getAll('awb').length === 1 && url.searchParams.get('awb') === number
    && url.searchParams.getAll('old_awb').length <= 1 && (url.searchParams.get('old_awb') ?? number) === number
    && url.searchParams.getAll('g-recaptcha-response').length === 1 && !!url.searchParams.get('g-recaptcha-response');
}

/**
 * Audio clips one address may ask Google for in an hour. A lookup asks one, and up to four when Google
 * wants more answers or a clip could not be heard. Google answers an address that asks too often with
 * its "Try again later" page.
 */
export const PASAREX_AUDIO_PER_HOUR = 10;
/** How long an address asks for no audio once Google answered with that page. */
export const PASAREX_AUDIO_REST_MS = 3_600_000;
const audioClips = new Map<string, number[]>();
const audioRests = new Map<string, number>();
const audioHolds = new HoldKind('pasarex-audio-rest', (key, until) => {
  audioRests.set(key, Math.max(audioRests.get(key) ?? 0, Math.min(until, Date.now() + PASAREX_AUDIO_REST_MS)));
});

/** What one address may still ask Google for: its clips of the last hour, and its rest after a block. */
export class AudioAllowance {
  constructor(private readonly key: string) {}

  resting(): boolean { return (audioRests.get(this.key) ?? 0) > Date.now(); }

  allow(): boolean { return !this.resting() && this.recent().length < PASAREX_AUDIO_PER_HOUR; }

  asked(): void { audioClips.set(this.key, [...this.recent(), Date.now()]); }

  blocked(): void {
    const until = Date.now() + PASAREX_AUDIO_REST_MS;
    audioRests.set(this.key, until);
    audioHolds.save(this.key, until);
  }

  private recent(): number[] {
    const since = Date.now() - 3_600_000;
    return (audioClips.get(this.key) ?? []).filter(time => time > since);
  }
}

/** The Chrome the `browser` step opens the tracker in, and what its address may still ask Google for. */
export interface PasarexChrome {
  allowance: Pick<AudioAllowance, 'allow' | 'resting'>;
  submit(visit: Pick<RecaptchaFormOptions, 'page' | 'request' | 'submit' | 'timeoutMs' | 'signal'>): Promise<RecaptchaFormVisit>;
}

/** The Chrome the environment names, or null without one. */
export function pasarexChrome(environment: AdapterEnvironment): PasarexChrome | null {
  const endpoint = environment.env.PASAREX_DEVTOOLS_WS_ENDPOINT?.trim() || null;
  if (!endpoint) return null;
  const proxyServer = environment.env.PASAREX_DEVTOOLS_PROXY_SERVER?.trim() || null;
  const rawSpeech = environment.env.SPEECH_RECOGNITION_URL?.trim() || null;
  // Checked here, so a mistyped address fails at setup with a message that leaves its key out.
  const speech = rawSpeech ? speechRecognitionUrl(rawSpeech) : null;
  // Each Chrome and route asks Google from an address of its own.
  const allowance = new AudioAllowance(serviceTag(`${endpoint} ${proxyServer ?? ''}`));
  const audio: RecaptchaAudio | null = speech ? {
    allow: () => allowance.allow(), asked: () => allowance.asked(), blocked: () => allowance.blocked(),
    transcribe: (pcm, signal) => recognizeSpeech(pcm, { url: speech, timeoutMs: 15_000, signal, fetcher: environment.fetcher }),
  } : null;
  return { allowance, submit: visit => submitRecaptchaForm({ ...visit, provider: PROVIDER, endpoint, proxyServer, maxBytes: MAX_PAGE_BYTES, audio }) };
}

/** The result page the Chrome kept, read as the browser service's is. */
export function parsePasarexVisit(visit: RecaptchaFormVisit, number: string): CarrierResult {
  const { capture, documentStatus } = visit;
  if (!capture) {
    if (documentStatus === 429) throw new RateLimitedError(PROVIDER);
    if (documentStatus !== null && [401, 403, 419, 428].includes(documentStatus)) throw new ChallengeError(PROVIDER, 'PasarEX refused its tracking page', { status: documentStatus });
    if (documentStatus !== null && documentStatus >= 400) throw new UpstreamHttpError(PROVIDER, documentStatus);
    throw new TransportError(PROVIDER, 'PasarEX did not answer its tracking form');
  }
  if ([401, 403, 419, 428].includes(capture.status)) throw new ChallengeError(PROVIDER, 'PasarEX refused its tracking form', { status: capture.status });
  if (capture.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(capture.headers['retry-after'], { dates: false }));
  // The form's endpoint answers a number it does not hold with a notice, so a 404 means the endpoint is gone.
  if (capture.status === 404 || capture.status === 410) throw new SchemaError(PROVIDER, 'PasarEX\'s tracking form is missing');
  if (capture.status !== 200) throw new UpstreamHttpError(PROVIDER, capture.status);
  if (capture.truncated || capture.body === null) throw new TransportError(PROVIDER, 'PasarEX tracking capture is incomplete');
  return parsePasarex(readPasarexPage(capture.body, number), number);
}

/**
 * How long lookups go straight to the read through the proxy once the browser service's own address
 * did not get past the checkbox. That address passes now and then however long ago it last failed,
 * so the rest waits out no block: it bounds how often a lookup spends a failing read there before
 * the proxied one, to twice a day, and the own address is still asked that often. Each browser
 * service has its own rest; a host that keeps adapters' holds (`keepAdapterHolds`) keeps it across
 * restarts.
 */
export const PASAREX_OWN_REST_MS = 12 * 3_600_000;
const ownRests = new Map<string, number>();
const ownHolds = new HoldKind('pasarex-own-rest', (key, until) => {
  ownRests.set(key, Math.max(ownRests.get(key) ?? 0, Math.min(until, Date.now() + PASAREX_OWN_REST_MS)));
});

export class PasarexTracker {
  private readonly chrome: PasarexChrome | null;

  constructor(private readonly environment: AdapterEnvironment, chrome?: PasarexChrome | null) {
    this.chrome = chrome === undefined ? pasarexChrome(environment) : chrome;
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePasarexNumber(raw), url = pasarexUrl(number);
    // A residential exit the caller configures, for a checkbox the service's own address could not get past.
    const proxy = this.environment.env.PASAREX_BROWSER_PROXY_URL?.trim() || undefined;
    // Without a proxy the own address is the only read, and it never rests.
    const service = this.environment.trawl?.endpoint?.href;
    const rest = proxy && service ? serviceTag(service) : null;
    const resting = rest !== null && (ownRests.get(rest) ?? 0) > Date.now();
    const read = (step: StepContext, through?: string) => this.read(url, number, step, through);
    // A Chrome whose address Google refuses audio, or that has asked for its hour's clips, is left out until then,
    // as it is from a lookup too short for its checkbox and a clip.
    const trawlReads = this.environment.trawl ? (proxy && !resting ? 2 : 1) : 0;
    const usable = this.chrome?.allowance.allow() && (context.budgetMs ?? Infinity) > PASAREX_DEVTOOLS_MIN_MS + 1_000;
    const chrome = usable ? this.chrome : null;
    const budgetMs = context.budgetMs ?? (chrome ? PASAREX_DEVTOOLS_MS : 0) + Math.max(1, trawlReads) * (PASAREX_BROWSER_MS + TRAWL_TRANSPORT_ALLOWANCE_MS);
    return runSteps({ carrier: 'pasarex', recorder: this.environment.recorder, signal: context.signal, budgetMs }, [
      { id: 'browser', enabled: chrome !== null, run: async ({ signal, remainingMs }) => {
        // The browser service's reads come after it, each with the time it needs when the budget holds them.
        const kept = remainingMs - 1_000 - trawlReads * (PASAREX_BROWSER_MS + TRAWL_TRANSPORT_ALLOWANCE_MS);
        const timeoutMs = Math.floor(Math.min(PASAREX_DEVTOOLS_MS, kept >= PASAREX_DEVTOOLS_MIN_MS ? kept : remainingMs - 1_000));
        if (timeoutMs < PASAREX_DEVTOOLS_MIN_MS) throw new BudgetExceededError(PROVIDER, remainingMs);
        const visit = await chrome!.submit({ page: url, request: (address, method) => pasarexFormRequest(address, method, number),
          submit: PASAREX_SUBMIT, timeoutMs, signal });
        signal.throwIfAborted();
        return parsePasarexVisit(visit, number);
      } },
      { id: 'trawl', enabled: !resting && (!chrome || this.environment.trawl !== null), run: async (step) => {
        try { return await read(step); } catch (error) {
          // The checkbox not passed here: the next lookups go straight through the proxy for a while.
          if (rest !== null && error instanceof ChallengeError) this.rest(rest, Date.now() + PASAREX_OWN_REST_MS);
          throw error;
        }
      } },
      // While the own address rests, the Chrome's failure of any kind a later read may mend leads here.
      { id: 'retry', enabled: proxy !== undefined, recovers: (error) => error instanceof ChallengeError || (resting && recoverableByDefault(error)), run: async (step) => {
        try { return await read(step, proxy); } catch (error) {
          // The rest holds while the proxied read gets past the checkbox: once it does not, the next lookup asks the
          // service's own address first again. This lookup does not, as a failed proxied read never falls back to it.
          if (resting && rest !== null && (error instanceof ChallengeError || carrierErrorKind(error) === 'transport')) this.rest(rest, Date.now());
          throw error;
        }
      } },
    ]);
  }

  /** Rests the service's own address until `until`, or ends its rest with a time already passed. */
  private rest(key: string, until: number): void {
    ownRests.set(key, until);
    ownHolds.save(key, until);
  }

  private async read(url: string, number: string, { signal, remainingMs }: StepContext, proxy?: string): Promise<CarrierResult> {
    // The tracker answers only after its reCAPTCHA checkbox: the browser service ticks it and sends the form.
    if (!this.environment.trawl) throw new ChallengeError(PROVIDER, 'PasarEX needs the browser tracking service');
    const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1000, Math.floor(remainingMs / 10)));
    const timeoutMs = Math.floor(Math.min(PASAREX_BROWSER_MS, remainingMs - allowance));
    if (timeoutMs < 8000) throw new BudgetExceededError(PROVIDER, remainingMs);
    try {
      const page = await this.environment.trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
        captureResponses: [PASAREX_RESULT], settleTimeout: timeoutMs, ...(proxy ? { proxy } : {}) }, { provider: PROVIDER, timeoutMs, signal,
        fetcher: this.environment.fetcher, requireSolved: false, captureWindow: 'last', maxBytes: 3 * MAX_BYTES });
      signal.throwIfAborted();
      if (page.url !== url) throw new SchemaError(PROVIDER, 'PasarEX left its tracking page');
      const rows = page.capturedResponses.filter(r => r.url === PASAREX_RESULT);
      if (rows.length > 5) throw new SchemaError(PROVIDER, 'PasarEX returned too many replies');
      let result: CarrierResult | undefined, failure: Error | undefined;
      for (const row of rows) {
        result = undefined;
        if (row.trackingNumberSubmitted !== number) throw new SchemaError(PROVIDER, 'PasarEX did not bind the whole request');
        if (row.error || row.truncated || row.base64Encoded) { failure = new TransportError(PROVIDER, 'PasarEX tracking capture is incomplete'); continue; }
        if ([401, 403, 419, 428].includes(row.status)) { failure = new ChallengeError(PROVIDER, 'PasarEX refused its tracking form', { status: row.status }); continue; }
        if (row.status === 429) {
          const value = Object.entries(row.headers).find(([k]) => k.toLowerCase() === 'retry-after')?.[1];
          failure = new RateLimitedError(PROVIDER, retryAfterMs(value, { dates: false })); continue;
        }
        // The form's endpoint answers a number it does not hold with a notice, so a 404 means the endpoint is gone.
        if (row.status === 404 || row.status === 410) { failure = new SchemaError(PROVIDER, 'PasarEX\'s tracking form is missing'); continue; }
        if (row.status !== 200) { failure = new UpstreamHttpError(PROVIDER, row.status); continue; }
        if (typeof row.body !== 'string' || new TextEncoder().encode(row.body).byteLength > MAX_BYTES) { failure = new TransportError(PROVIDER); continue; }
        let data: unknown; try { data = JSON.parse(row.body); } catch { throw new SchemaError(PROVIDER, 'PasarEX returned invalid tracking JSON'); }
        try { result = parsePasarex(data, number); failure = undefined; }
        catch (error) { if (!(error instanceof Error) || error instanceof SchemaError) throw error; failure = error; }
      }
      if (result) return result;
      if (failure) throw failure;
      if (page.statusCode === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403, 419, 428].includes(page.statusCode)) throw new ChallengeError(PROVIDER, 'PasarEX refused its tracking page', { status: page.statusCode });
      if (page.statusCode >= 400) throw new UpstreamHttpError(PROVIDER, page.statusCode);
      // No status: the browser never opened the tracker, so its checkbox was not reached.
      if (!page.statusCode) throw new TransportError(PROVIDER, 'PasarEX\'s tracking page did not load');
      throw new ChallengeError(PROVIDER, 'PasarEX did not complete its checkbox');
    } catch (error) {
      if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
      if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
      throw error;
    }
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new PasarexTracker(environment);
  return { id: 'pasarex', steps: ['browser', 'trawl', 'retry'], recordsSteps: true, track: (input, context) => tracker.fetch(input.number, context) };
};
