import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { GHAPEX_MAX_BYTES, ghapexSpellings, isGhapexNotFound, normalizeGhapexNumber, parseGhapexReply, PROVIDER } from './parser.js';

export { ghapexSpellings, normalizeGhapexNumber, parseGhapexReply } from './parser.js';

/** Ghapex's tracking page, and the service its script asks. */
export const PAGE = 'https://ghapex.com/public-tracking';
export const LOOKUP = 'https://stagingprime.ghapex.com/api/ghp/track/';
const BLOCK = /<html|cloudflare|attention required|just a moment/i;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** One spelling's order, or null for the tracker's own not-found answer. */
  private async ask(spelling: string, number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult | null> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}${encodeURIComponent(spelling)}`, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://ghapex.com', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: GHAPEX_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    const body = decodeText(bytes, 'utf-8');
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (isGhapexNotFound(response.status, body)) return null;
    if (response.status === 403 && BLOCK.test(body.slice(0, 4000))) throw new ChallengeError(PROVIDER, 'Ghapex answered with a block page');
    // A redirect, a refusal or a missing route is a moved or unavailable service.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'Ghapex tracking is unavailable', { status: response.status });
    if (!/\bjson\b/i.test(response.headers.get('content-type') ?? '')) {
      if (BLOCK.test(body.slice(0, 4000))) throw new ChallengeError(PROVIDER, 'Ghapex answered with a block page');
      throw new SchemaError(PROVIDER, 'Ghapex answered with a page instead of its tracking reply');
    }
    return parseGhapexReply(body, number);
  }

  /** The spellings in turn, as the page asks them: not found only when the tracker knows none of them. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = Date.now() + timeoutMs;
    for (const spelling of ghapexSpellings(number)) {
      const found = await this.ask(spelling, number, signal, Math.max(1, deadline - Date.now()));
      if (found) return found;
    }
    throw new NotFoundError(PROVIDER);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeGhapexNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeGhapexNumber(number))),
  };
};
