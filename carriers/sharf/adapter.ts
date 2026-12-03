import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, MaintenanceError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isSharfNotFound, normalizeSharfNumber, parseSharfReply, PROVIDER, SHARF_MAX_BYTES } from './parser.js';

/** Sharf's tracking page and the lookup its script posts to, over HTTPS. */
export const PAGE = 'https://envia.holasharf.com/tracking';
export const LOOKUP = 'https://saio.holascharff.com/api2/tracking/consultGuide';

const REDIRECTS = [301, 302, 303, 307, 308];
// A firewall's or bot check's page in place of the tracker's JSON.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied)|_cf_chl_opt|cf-turnstile|challenge-platform/i;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The post the tracking page's script makes: the guide alone, without a session, token or CAPTCHA. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Origin: 'https://envia.holasharf.com',
        Referer: `${PAGE}/${encodeURIComponent(number)}`, 'User-Agent': userAgentOf(this.options.userAgent) },
      body: JSON.stringify({ guide: number }),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: SHARF_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [...REDIRECTS, 400, 401, 403, 404, 405, 410, 429, 503] });
    const { status } = response;
    const body = decodeText(bytes, 'utf-8');
    if (status === 429) throw new RateLimitedError(PROVIDER);
    if ((status === 403 || status === 503) && BLOCKED.test(body.slice(0, 64_000))) {
      throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status });
    }
    if (status === 503) throw new MaintenanceError(PROVIDER, undefined, { status });
    // Only the tracker's own answer is a guide it does not hold; a 404 without it is a route it no longer has.
    if (status === 404 && isSharfNotFound(body)) return parseSharfReply(body, number);
    if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    if (!body.trimStart().startsWith('{') && BLOCKED.test(body.slice(0, 64_000))) {
      throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status });
    }
    return parseSharfReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSharfNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'sharf', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'sharf', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSharfNumber(number))),
  };
};
