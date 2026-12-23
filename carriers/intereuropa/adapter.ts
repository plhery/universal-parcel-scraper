import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { INTEREUROPA_MAX_BYTES, isBlockedPage, normalizeIntereuropaNumber, parseIntereuropaPage, PROVIDER } from './parser.js';

export { normalizeIntereuropaNumber, parseIntereuropaPage } from './parser.js';

/** The older tracking form, sent as the referrer. */
export const INTEREUROPA_FORM = 'https://orders.intereuropa.si/ietracking/';
/** The page the form opens for one order. Its other two fields pick a piece and an action, and stay empty. */
export const intereuropaLookup = (number: string) => `${INTEREUROPA_FORM}GetPaketInfo.aspx?${new URLSearchParams({ Input: number, Input2: '', Action: '' })}`;

/** One lookup as the form makes it. Only HTTP 200 is an answer. */
async function readIntereuropa(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(intereuropaLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'text/html,application/xhtml+xml', Referer: INTEREUROPA_FORM, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: INTEREUROPA_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (isBlockedPage(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
  return parseIntereuropaPage(body, number);
}

export class IntereuropaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeIntereuropaNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readIntereuropa(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'intereuropa', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new IntereuropaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'intereuropa', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
