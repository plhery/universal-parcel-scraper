import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ADEX_MAX_BYTES, normalizeAdexNumber, parseAdexHistory, PROVIDER, readAdexCheck, readAdexNonce } from './parser.js';

/** The tracking page, which gives its script the nonce. */
export const ADEX_PAGE = 'https://adex.al/gjurmo/';
/** The site's WordPress handler the page's script posts to. */
export const ADEX_LOOKUP = 'https://adex.al/wp-admin/admin-ajax.php';
const REDIRECTS = [301, 302, 303, 307, 308];
const CHALLENGE = /_cf_chl_opt|cf-turnstile|challenge-platform|<title>\s*(?:Just a moment|Attention Required|Access denied)/i;
// WordPress's answer to a stale or missing nonce.
const REFUSED_NONCE = /^\s*-1\s*$/;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAdexNumber(raw);
    // One attempt reads the page's nonce, then checks the code and asks its history, as the page's script does.
    const attempt = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = performance.now() + timeoutMs;
      // A request left without time fails as a timeout, which the retry can recover.
      const left = () => Math.max(1, Math.floor(deadline - performance.now()));
      const userAgent = userAgentOf(this.options.userAgent);
      const page = await fetchBounded(ADEX_PAGE, { method: 'GET', signal, headers: { Accept: 'text/html', 'User-Agent': userAgent } },
        { provider: PROVIDER, timeoutMs: left(), maxBytes: ADEX_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher,
          allowHttpStatuses: [...REDIRECTS, 403, 404, 410, 429] });
      if (page.response.status === 429) throw new RateLimitedError(PROVIDER);
      const html = decodeText(page.bytes);
      if (page.response.status === 403 || CHALLENGE.test(html.slice(0, 64_000))) {
        throw new ChallengeError(PROVIDER, `${PROVIDER} refused its tracking page`, { status: page.response.status });
      }
      if (page.response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: page.response.status });
      const security = readAdexNonce(html);
      const ask = async (job: string): Promise<unknown> => {
        signal.throwIfAborted();
        const body = new URLSearchParams({ action: 'adex_backend_call', job, 'pod_codes[]': number, security });
        const { response, bytes } = await fetchBounded(ADEX_LOOKUP, { method: 'POST', signal, headers: {
          Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest', Origin: 'https://adex.al', Referer: ADEX_PAGE, 'User-Agent': userAgent,
        }, body: body.toString() }, { provider: PROVIDER, timeoutMs: left(), maxBytes: ADEX_MAX_BYTES, redirect: 'manual',
          fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 400, 403, 404, 410, 429] });
        const text = decodeText(bytes);
        if (response.status === 429) throw new RateLimitedError(PROVIDER);
        // A nonce the site no longer accepts says nothing about the parcel.
        if (response.status === 403 && REFUSED_NONCE.test(text)) {
          throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the page's nonce`, { reason: 'session_rejected' });
        }
        if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the lookup`, { status: 403 });
        // A redirect, a missing route or WordPress's 400 for an action it no longer has is a moved service.
        if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
        try {
          return JSON.parse(text);
        } catch (cause) {
          if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { cause });
          throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
        }
      };
      readAdexCheck(await ask('adex_verify_pod_ids'));
      return parseAdexHistory(await ask('adex_get_order_history'), number);
    };
    // An attempt that fails to reach the site, or hangs, gets one more with a fresh nonce:
    // the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'adex-al', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => attempt(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => attempt(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'adex-al', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAdexNumber(number))),
  };
};
