import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { isRecord } from '../../core/types.js';
import { macSpeedysToken, normalizeMacSpeedysNumber, PAGE_MAX_BYTES, parseMacSpeedysReply, PROVIDER, REPLY_MAX_BYTES } from './parser.js';

/** The home page, whose tracking form carries the token, and the plugin it asks. */
export const PAGE = 'https://www.macspeedys.com/';
export function lookupUrl(number: string, token: string): string {
  const query = new URLSearchParams({ action: 'track_parcels', token, tracking_number: number });
  return `${PAGE}wp-content/plugins/Macspeedys/public/ajax.php?${query.toString()}`;
}
const STATUSES = [301, 302, 303, 307, 308, 403, 404, 410, 429, 500, 502, 503, 504];
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied)|captcha/i;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeMacSpeedysNumber(raw);
    const userAgent = userAgentOf(this.options.userAgent);

    const get = async (url: string, accept: string, maxBytes: number, signal: AbortSignal, timeoutMs: number) => {
      const { response, bytes } = await fetchBounded(url, { signal, headers: { Accept: accept, Referer: PAGE, 'User-Agent': userAgent } },
        { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes, timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual',
          allowHttpStatuses: STATUSES });
      signal.throwIfAborted();
      const text = decodeText(bytes, 'utf-8');
      if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
      if (response.headers.get('cf-mitigated') === 'challenge' || CHALLENGE.test(text.slice(0, 64_000))) {
        throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`, { status: response.status });
      }
      return { status: response.status, text };
    };

    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const started = Date.now();
      const page = await get(PAGE, 'text/html', PAGE_MAX_BYTES, signal, timeoutMs * 0.6);
      if (page.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the home page`, { status: 403 });
      if (page.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} home page is unavailable`, { status: page.status });
      const token = macSpeedysToken(page.text);
      if (!token) throw new SchemaError(PROVIDER, `${PROVIDER} home page no longer carries its tracking token`);

      const reply = await get(lookupUrl(number, token), 'application/json', REPLY_MAX_BYTES, signal, timeoutMs - (Date.now() - started));
      let body: unknown;
      try { body = JSON.parse(reply.text); } catch { body = undefined; }
      if (reply.status === 403) {
        // WordPress refuses a token past its life with this answer; the page then needs reloading, as its own link says.
        if (isRecord(body) && body.code === 'wp_die') throw new TransportError(PROVIDER, `${PROVIDER} refused the page's token as expired`, { status: 403 });
        throw new ChallengeError(PROVIDER, `${PROVIDER} refused the lookup`, { status: 403 });
      }
      if (reply.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking is unavailable`, { status: reply.status });
      if (body === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
      return parseMacSpeedysReply(body, number);
    };

    return runSteps({ carrier: 'macspeedys', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      // A lookup that fails to reach the site, or hangs, gets one more try: the first gets half of the budget.
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'macspeedys', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
