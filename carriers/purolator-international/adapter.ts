import { recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { normalizePurolatorInternationalNumber, parsePurolatorInternational, PROVIDER, PUROLATOR_INTERNATIONAL_MAX_BYTES } from './parser.js';

export { normalizePurolatorInternationalNumber, parsePurolatorInternational } from './parser.js';

/** The quick-track service the tracker's page asks, on the TS2000 server behind purolatorinternational.com's tracker. */
export const PUROLATOR_INTERNATIONAL_LOOKUP = 'https://purolator.ts2000.net/quickTrack/List';
/** The tracker's results page for one number, which the site's tracking form opens in a frame. */
export const PUROLATOR_INTERNATIONAL_PAGE = 'https://purolator.ts2000.net/iframe/quicktrackmultiresults/';
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 20_000;
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|_Incapsula_Resource|<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|captcha/i;

/** The search the page sends for a number typed in its box: a single shipment, by tracking number. */
export function purolatorInternationalSearch(number: string): Record<string, unknown> {
  return { trackingNumber: number, searchType: 0, searchTypeId: 0, startIndex: 0, limit: 10_000, search: number, sort: null, quickTrackType: 0 };
}

export class PurolatorInternationalTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(PUROLATOR_INTERNATIONAL_LOOKUP, { method: 'POST', signal, headers: {
      Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Origin: 'https://purolator.ts2000.net',
      Referer: PUROLATOR_INTERNATIONAL_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
    }, body: JSON.stringify(purolatorInternationalSearch(number)) }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      maxBytes: PUROLATOR_INTERNATIONAL_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 403, 429] });
    const body = decodeText(bytes);
    // A refusal or redirect is never a missing shipment. A burst of lookups gets Cloudflare's check page with a 429,
    // which lifts within minutes.
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'Purolator International refused the request', { status: response.status });
    if (response.status === 429) {
      throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')), 'Purolator International limited the requests',
        { status: response.status });
    }
    if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, 'Purolator International moved its tracking service', { status: response.status });
    if (response.status !== 200) throw new IndeterminateError(PROVIDER, 'Purolator International did not answer with its tracking reply');
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch (cause) {
      if (response.headers.get('cf-mitigated') === 'challenge' || CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Purolator International answered with a browser check', { cause });
      throw new SchemaError(PROVIDER, 'Purolator International returned a reply that is not JSON', { cause });
    }
    return parsePurolatorInternational(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizePurolatorInternationalNumber(raw);
    // A read that fails to reach the service, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: 'purolator-international', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PurolatorInternationalTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'purolator-international', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context)),
  };
};
