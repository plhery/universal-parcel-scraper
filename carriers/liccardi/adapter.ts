import { accepted, recognizeFromBrowserLookup, recognizeFromLookup, type AdapterFactory, type BrowserRecognition, type Recognition, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, carrierErrorKind, ChallengeError, NoHistoryError, NotFoundError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { DirectRest } from '../../core/runner/directRest.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { browserContextProxy } from '../../core/transport/browserRouteTrial.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import type { TrawlCapturedResponse, TrawlClient } from '../../core/transport/trawl.js';
import { isRecord } from '../../core/types.js';
import { LICCARDI_MAX_BYTES, normalizeLiccardiNumber, parseLiccardi, PROVIDER } from './parser.js';

/** The lookup the tracking page on my.liccarditrasporti.com makes for the number in its address. */
export const LICCARDI_API = 'https://operativo.liccarditrasporti.com/ope/rest/tracking/';
/** The tracking page, which looks up the number in its address as it loads. */
export const LICCARDI_PAGE = 'https://my.liccarditrasporti.com/segui';
// The service refuses a lookup that does not come from the tracking page.
const REFERER = 'https://my.liccarditrasporti.com/';
const REDIRECTS = [301, 302, 303, 307, 308];
// The status SafeLine, the firewall in front of the tracker, answers with its browser check.
const SAFELINE_CHECK = 468;
// Bot checks the SafeLine firewall, or a CDN, could put in place of the reply.
const CHALLENGE = /safeline|<title>\s*Controllo di Sicurezza|_cf_chl_opt|cf-turnstile|<title>\s*Just a moment/i;

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Liccardi answered with a browser check', { cause });
    throw new SchemaError(PROVIDER, 'Liccardi returned a reply that is not JSON', { cause });
  }
}

/** The service's own answer for a number it does not know: HTTP 404 with this body. */
export function isLiccardiNotFound(payload: unknown): boolean {
  return isRecord(payload) && payload.status === 404 && /^shipment not found$/i.test(clean(payload.message, 100));
}

/** The reply the browser service's helper kept for the page's own lookup of this number. */
export function parseLiccardiCapture(captured: readonly TrawlCapturedResponse[], number: string): CarrierResult {
  const reply = captured.filter((row) => row.url === LICCARDI_API && row.trackingNumberSubmitted === number).at(-1);
  if (!reply) throw new ChallengeError(PROVIDER, 'Liccardi\'s firewall did not let the tracking page look the number up');
  if (reply.status === 429 || reply.status >= 500) throw new UpstreamHttpError(PROVIDER, reply.status);
  if (reply.status !== 200 && reply.status !== 404 || reply.error === 'challenge-html') {
    throw new ChallengeError(PROVIDER, 'Liccardi\'s firewall refused the tracking page\'s lookup', { status: reply.status });
  }
  if (reply.truncated || reply.base64Encoded || reply.error === 'invalid-json') throw new SchemaError(PROVIDER, 'Liccardi returned a reply that is not JSON');
  if (reply.error || reply.body === null) throw new TransportError(PROVIDER, 'Liccardi\'s reply to the tracking page was not read');
  let payload: unknown;
  try {
    payload = JSON.parse(reply.body);
  } catch (cause) {
    throw new SchemaError(PROVIDER, 'Liccardi returned a reply that is not JSON', { cause });
  }
  if (reply.status === 404) {
    if (isLiccardiNotFound(payload)) throw new NotFoundError(PROVIDER);
    throw new TransportError(PROVIDER, 'Liccardi tracking lookup is unavailable', { status: 404 });
  }
  return parseLiccardi(payload, number);
}

export class LiccardiTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; trawl?: TrawlClient | null;
    /** The proxy the browser service opens the tracking page's whole context through, for an address SafeLine lets through. */
    browserProxy?: string | null; } = {}) {}

  private async browser(number: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    const trawl = this.options.trawl;
    if (!trawl) throw new ChallengeError(PROVIDER, 'Liccardi needs the browser service');
    const timeoutMs = Math.floor(remainingMs);
    if (timeoutMs <= 5000) throw new BudgetExceededError(PROVIDER, timeoutMs);
    const page = await trawl.scrape({
      url: `${LICCARDI_PAGE}?${new URLSearchParams({ ldv: number })}`, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs - 2000,
      captureResponses: [LICCARDI_API], ...(this.options.browserProxy ? { proxy: this.options.browserProxy } : {}),
    }, { provider: PROVIDER, signal, timeoutMs, maxBytes: 4_000_000, requireSolved: false, captureWindow: 'last',
      allowHttpStatuses: [SAFELINE_CHECK], fetcher: this.options.fetcher });
    return parseLiccardiCapture(page.capturedResponses, number);
  }

  /** The shipment from the tracking page in the browser service alone, for a number the lookup met a check on. */
  async page(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeLiccardiNumber(raw);
    return runSteps({ carrier: 'liccardi', budgetMs: context.budgetMs ?? 45_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'trawl', run: ({ signal, remainingMs }) => this.browser(number, signal, remainingMs) },
    ]);
  }

  /** The shipment, from the lookup, or with `browser` from the tracking page in the browser service once the lookup meets a check. */
  async fetch(raw: string, context: TrackingContext = {}, { browser = true }: { browser?: boolean } = {}): Promise<CarrierResult> {
    const number = normalizeLiccardiNumber(raw);
    const trawl = browser && this.options.trawl ? this.options.trawl : null;
    // While the lookup's host refuses plain HTTP, the browser step reads the shipment and the direct steps rest.
    const rest = new DirectRest('liccardi', trawl);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(`${LICCARDI_API}${number}`, { method: 'GET', signal, headers: {
        Accept: 'application/json', Referer: REFERER, 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: LICCARDI_MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410, SAFELINE_CHECK] });
      if (response.status === SAFELINE_CHECK) throw new ChallengeError(PROVIDER, 'Liccardi answered with its firewall\'s browser check', { status: SAFELINE_CHECK });
      if (response.status === 404) {
        let body: unknown;
        try {
          body = JSON.parse(decodeText(bytes));
        } catch {
          body = null;
        }
        if (isLiccardiNotFound(body)) throw new NotFoundError(PROVIDER);
      }
      // Any other 404, a 410 or a redirect is a moved route.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'Liccardi tracking lookup is unavailable', { status: response.status });
      return parseLiccardi(json(decodeText(bytes)), number);
    };
    const direct = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      try {
        return await read(signal, timeoutMs);
      } catch (error) {
        if (carrierErrorKind(error) === 'challenge') rest.refused();
        throw error;
      }
    };
    // A lookup that fails to reach the tracker, or hangs, gets one more try:
    // the first gets half of the budget, so the retry fits in the rest. With
    // the browser service each gets at most ten seconds, which leaves the page its time.
    const resting = rest.resting;
    return runSteps({ carrier: 'liccardi', budgetMs: context.budgetMs ?? (trawl ? 60_000 : 15_000), signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', enabled: !resting, run: ({ signal, remainingMs }) => direct(signal, trawl ? Math.min(firstAttemptMs(remainingMs), 10_000) : firstAttemptMs(remainingMs)) },
      { ...networkRetryStep(({ signal, remainingMs }) => direct(signal, trawl ? Math.min(remainingMs / 3, 10_000) : remainingMs)), enabled: !resting },
      { id: 'trawl', enabled: Boolean(trawl), recovers: (error) => carrierErrorKind(error) === 'challenge',
        run: ({ signal, remainingMs }) => this.browser(number, signal, remainingMs) },
    ]);
  }
}

/** Whether the failure is the service's answer for a shipment it returned without a scan or a summary event. */
function heldWithoutHistory(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1, current = current.cause) {
    if (current instanceof NoHistoryError) return true;
  }
  return false;
}

/** When the shipment last moved, or null. */
function activityOf(result: CarrierResult): string | null {
  const updated = Date.parse(result.last_update ?? '');
  return Number.isFinite(updated) ? new Date(updated).toISOString() : null;
}

/**
 * Whether Liccardi holds the number. The service answers an unknown one with its own 404, so a
 * shipment it returns is held even before its parcels' first scan, with a summary event or none.
 */
export async function recognizeLiccardi(tracker: LiccardiTracker, number: string, context?: TrackingContext): Promise<Recognition> {
  let result: CarrierResult | undefined;
  try {
    // HTTP recognition reads the lookup only; the page answers in the browser phase.
    const answer = await recognizeFromLookup(async () => (result = await tracker.fetch(number, context, { browser: false })),
      () => accepted(() => normalizeLiccardiNumber(number)));
    if (answer.known || !result) return answer;
    return { known: true, lastActivityAt: activityOf(result) };
  } catch (error) {
    if (heldWithoutHistory(error)) return { known: true, lastActivityAt: null };
    throw error;
  }
}

/**
 * Whether the tracking page shows a shipment for the number, once the lookup met the firewall. A
 * throttle, a malformed reply or a refused number from the lookup stands, and the page is not asked.
 */
export async function recognizeLiccardiPage(tracker: LiccardiTracker, number: string, context?: TrackingContext,
  previous?: unknown): Promise<BrowserRecognition> {
  if (['rate_limited', 'schema', 'invalid_input'].includes(carrierErrorKind(previous) ?? '')) throw previous;
  if (!accepted(() => normalizeLiccardiNumber(number))) return { known: false, lastActivityAt: null };
  let result: CarrierResult | undefined;
  try {
    const answer = await recognizeFromBrowserLookup(async () => (result = await tracker.page(number, context)));
    if (answer.known || !result) return answer;
    // A shipment with its summary's event alone is held as over HTTP, with no history to reuse.
    return { known: true, lastActivityAt: activityOf(result) };
  } catch (error) {
    if (heldWithoutHistory(error)) return { known: true, lastActivityAt: null };
    throw error;
  }
}

export const adapter: AdapterFactory = (environment) => {
  const browserProxy = environment.env.LICCARDI_BROWSER_PROXY_URL?.trim() || null;
  // Checked here, so a mistyped proxy fails at setup with a message that leaves its value out.
  if (browserProxy) browserContextProxy(browserProxy);
  const tracker = new LiccardiTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent,
    trawl: environment.trawl, browserProxy });
  return {
    id: 'liccardi', recordsSteps: true, steps: ['direct', 'retry', 'trawl'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeLiccardi(tracker, number, context),
    recognizeWithBrowser: (number, context, previous) => recognizeLiccardiPage(tracker, number, context, previous),
  };
};
