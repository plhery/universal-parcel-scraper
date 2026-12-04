import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isBlockedPage, normalizeShunBangNumber, parseShunBangPage, PROVIDER, SHUNBANG_MAX_BYTES } from './parser.js';

export { normalizeShunBangNumber, parseShunBangPage } from './parser.js';

/** The tracker's results page, sent as the referrer. The host answers plain HTTP only. */
export const SHUNBANG_PAGE = 'http://tracking.kjy.com/track_kjy.html';
// The alphabet the page writes into `#random_sign` for its code.
const SIGN = 'PXhw7UT1B0a9kQLLXsjIASmOewxYG4CHo5Jyfg2b8FLpEcRr3WtVnlqMidu6cN';

/**
 * The code the page sends beside the number, as its `encode` makes it from the number's first character: that
 * character moved three places along the alphabet (kept when the alphabet lacks it), between two random characters
 * of the alphabet.
 */
export function shunBangCode(number: string, random: () => number = Math.random): string {
  const first = number.charAt(0);
  const at = SIGN.indexOf(first);
  const pick = () => SIGN.charAt(Math.floor(random() * SIGN.length));
  return `${pick()}${at < 0 ? first : SIGN.charAt((at + 3) % SIGN.length)}${pick()}`;
}

/** The page the form opens for one number. */
export const shunBangLookup = (number: string, code = shunBangCode(number)) =>
  `http://tracking.kjy.com/track_kjy?${new URLSearchParams({ xfc: code, shipment: number })}`;

/** One lookup as the form makes it. Only HTTP 200 is an answer. */
async function readShunBang(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(shunBangLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'text/html,application/xhtml+xml', Referer: SHUNBANG_PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: SHUNBANG_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (isBlockedPage(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
  return parseShunBangPage(body, number);
}

export class ShunBangTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeShunBangNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readShunBang(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'shunbang-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ShunBangTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'shunbang-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeShunBangNumber(number))),
  };
};
