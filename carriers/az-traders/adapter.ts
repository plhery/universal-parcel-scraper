import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { AZ_MAX_BYTES, AZ_PAGE_MAX_BYTES, CARRIER, normalizeAzNumber, parseAzNonce, parseAzTraders, PROVIDER } from './parser.js';

export { normalizeAzNumber, parseAzNonce, parseAzTraders } from './parser.js';

/** The tracking page, whose form sends the number with the plugin's nonce. */
export const AZ_PAGE = 'https://www.azbusinesssolution.com/track-your-shipment/';
/** The WordPress endpoint the form's script posts to. */
export const AZ_API = 'https://www.azbusinesssolution.com/wp-admin/admin-ajax.php';
const REDIRECTS = [301, 302, 303, 307, 308];
// The site's gate answers a page asking for a script to set this cookie; the page's visitors carry it.
const GATE_COOKIE = 'hc_js_gate=1';
const CHALLENGE = /Checking your browser|_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access denied)/i;

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`, { cause });
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

export class AzTradersTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAzNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = performance.now() + timeoutMs;
      const options = (maxBytes: number, allowed: readonly number[]) => ({ provider: CARRIER, maxBytes, redirect: 'manual' as const,
        timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, ...allowed] });
      const userAgent = userAgentOf(this.options.userAgent);
      // The page carries the nonce the form sends. It is read fresh for every lookup.
      const page = await fetchBounded(AZ_PAGE, { method: 'GET', signal, headers: {
        Accept: 'text/html,application/xhtml+xml', Cookie: GATE_COOKIE, 'User-Agent': userAgent,
      } }, options(AZ_PAGE_MAX_BYTES, [403, 404, 410, 503]));
      const html = decodeText(page.bytes);
      if (page.response.status !== 200) {
        if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
        throw new TransportError(CARRIER, `${PROVIDER} tracking page is unavailable`, { status: page.response.status });
      }
      const nonce = parseAzNonce(html);
      const { response, bytes } = await fetchBounded(AZ_API, { method: 'POST', signal, headers: {
        Accept: 'application/json, text/javascript, */*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest', Referer: AZ_PAGE, Cookie: GATE_COOKIE, 'User-Agent': userAgent,
      }, body: new URLSearchParams({ order_number: number, order_email: '', customer_notes_label: 'Add Note',
        action: 'ewd_otp_get_order', nonce }).toString() }, options(AZ_MAX_BYTES, [400, 403, 404, 410, 503]));
      const text = decodeText(bytes);
      // WordPress answers a nonce it does not accept with HTTP 403 and `-1`, and an action no plugin registers with
      // HTTP 400 and `0`.
      if (response.status === 403 && text.trim() === '-1') {
        throw new IndeterminateError(CARRIER, `${PROVIDER} refused the tracking page’s nonce`, { reason: 'nonce_expired' });
      }
      if (response.status !== 200) {
        if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
        throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
      }
      return parseAzTraders(json(text), number);
    };
    // A read that fails to reach the site, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AzTradersTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAzNumber(number))),
  };
};
