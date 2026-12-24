import makeFetchCookie from 'fetch-cookie';
import { CookieJar } from 'tough-cookie';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { OneExpressOcr } from './ocr.js';
import { CARRIER, isChallenge, normalizeOneExpressNumber, parseOneExpress, PROVIDER, ONE_EXPRESS_MAX_BYTES, oneExpressRefusedCode } from './parser.js';

export { normalizeOneExpressNumber, parseOneExpress, oneExpressRefusedCode } from './parser.js';

const ORIGIN = 'https://www.one-express.cn';
/** The search form, which posts the number and the code to itself. */
export const ONE_EXPRESS_PAGE = `${ORIGIN}/app/Index/track`;
/** The verify code picture, which opens the PHP session its code is kept in. */
export const ONE_EXPRESS_CAPTCHA = `${ORIGIN}/app/Index/verify`;
const ANSWER = /^\d{4}$/;
// Pictures per lookup. The shared model reads about four in five, so four leave few lookups without an accepted code.
const PICTURES = 4;
// Time one more picture needs: the picture, reading it and the search.
const PICTURE_MS = 4_000;
const DEFAULT_BUDGET_MS = 25_000;
type Solver = (image: Uint8Array, signal: AbortSignal) => Promise<string>;

export class OneExpressTracker {
  private readonly ocr = new OneExpressOcr();
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; solveCaptcha?: Solver } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeOneExpressNumber(raw);
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const left = () => {
        signal.throwIfAborted(); const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        return remaining;
      };
      const request = async (fetcher: typeof fetch, url: string, accept: string, maxBytes: number, body?: string) => {
        const { response, bytes } = await fetchBounded(url, { signal, ...(body ? { method: 'POST', body } : {}),
          headers: { Accept: accept, Referer: ONE_EXPRESS_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
            ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } },
        { provider: PROVIDER, timeoutMs: left(), maxBytes, fetcher, redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410] });
        if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
        if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page moved`, { status: response.status });
        return bytes;
      };
      try {
        let refused = 0, unread = 0;
        for (let picture = 0; picture < PICTURES; picture++) {
          if (picture && left() < PICTURE_MS) break;
          // Each picture opens a session of its own, so a session the server dropped is never asked again.
          const fetcher = makeFetchCookie(this.options.fetcher ?? fetch, new CookieJar());
          const image = await request(fetcher, ONE_EXPRESS_CAPTCHA, 'image/avif,image/webp,image/*,*/*;q=0.8', 20_000);
          if (isChallenge(decodeText(image))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
          const code = await (this.options.solveCaptcha ?? this.ocr.solve.bind(this.ocr))(image, signal);
          // A reading that is not four digits is not sent: a new picture costs less than a refused search.
          if (!ANSWER.test(code)) { unread++; continue; }
          const html = decodeText(await request(fetcher, ONE_EXPRESS_PAGE, 'text/html,application/xhtml+xml', ONE_EXPRESS_MAX_BYTES,
            new URLSearchParams({ number, verify: code, act: 'do' }).toString()));
          if (oneExpressRefusedCode(html)) { refused++; continue; }
          return parseOneExpress(html, number);
        }
        throw new ChallengeError(PROVIDER, `${PROVIDER} verify code unsolved: ${refused} refused, ${unread} unread`);
      } catch (error) {
        // Raw transport diagnostics can carry the session cookie.
        if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
        if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
        throw error;
      }
    } }]);
  }
  close() { return this.ocr.close(); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new OneExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeOneExpressNumber(number))),
  };
};
