import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { challenged, HIGHLIGHT_MAX_BYTES, highlightNonce, normalizeHighlightNumber, parseHighlightReply, PROVIDER, refusesNonce } from './parser.js';

/** Highlight Express's tracker, over HTTPS. */
export const ORIGIN = 'https://highlightexpress.co.uk';
export const PAGE = `${ORIGIN}/shipment-tracking/`;
export const LOOKUP = `${ORIGIN}/wp-admin/admin-ajax.php`;
// The tracking page is about a hundred kilobytes.
const PAGE_MAX_BYTES = 1024 * 1024;
const REFUSED = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503];

interface Answer { status: number; body: string }

class Tracker {
  /** The page's nonce, kept while the tracker takes it. */
  private nonce: string | null = null;

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The nonce the tracking page gives every visitor. */
  private async freshNonce(signal: AbortSignal, timeoutMs: number): Promise<string> {
    const { response, bytes } = await fetchBounded(PAGE, {
      signal, headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: PAGE_MAX_BYTES, timeoutMs, redirect: 'manual', allowHttpStatuses: REFUSED });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    const page = decodeText(bytes, 'utf-8');
    if (challenged(page)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
    const nonce = highlightNonce(page);
    if (!nonce) throw new SchemaError(PROVIDER, `${PROVIDER} tracking page has no nonce`);
    this.nonce = nonce;
    return nonce;
  }

  /** The number posted as the plugin's script posts it. */
  private async post(number: string, nonce: string, signal: AbortSignal, timeoutMs: number): Promise<Answer> {
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST', signal,
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Origin: ORIGIN, Referer: PAGE, 'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(this.options.userAgent) },
      body: new URLSearchParams({ order_number: number, order_email: '', customer_notes_label: 'Add Note', action: 'ewd_otp_get_order', nonce }).toString(),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: HIGHLIGHT_MAX_BYTES, timeoutMs, redirect: 'manual', allowHttpStatuses: REFUSED });
    return { status: response.status, body: decodeText(bytes, 'utf-8') };
  }

  /** The number posted with the kept nonce, or a fresh page's when the tracker refuses it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const kept = this.nonce;
    let answer = await this.post(number, kept ?? await this.freshNonce(signal, timeoutMs), signal, timeoutMs);
    if (kept && refusesNonce(answer.status, answer.body)) {
      this.nonce = null;
      answer = await this.post(number, await this.freshNonce(signal, timeoutMs), signal, timeoutMs);
    }
    if (answer.status === 429) throw new RateLimitedError(PROVIDER);
    if (challenged(answer.body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    if (refusesNonce(answer.status, answer.body)) {
      this.nonce = null;
      throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the page's session`);
    }
    // The action answers every number with HTTP 200; a redirect, a refusal or a missing route is a moved service.
    if (answer.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: answer.status });
    return parseHighlightReply(answer.body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeHighlightNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'highlight-express', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'highlight-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeHighlightNumber(number))),
  };
};
