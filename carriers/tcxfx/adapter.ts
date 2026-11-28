import makeFetchCookie from 'fetch-cookie';
import { CookieJar } from 'tough-cookie';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { TcxfxOcr } from './ocr.js';
import { CARRIER, normalizeTcxfxNumber, parseTcxfx, PROVIDER, TCXFX_MAX_BYTES, tcxfxCodeRefused, tcxfxJson, tcxfxPicture } from './parser.js';

export { normalizeTcxfxNumber, parseTcxfx, tcxfxCodeRefused, tcxfxPicture, tcxfxText } from './parser.js';

// The site answers plain HTTP only: its HTTPS certificate is another host's.
const ORIGIN = 'http://www.tcxfx.cn';
/** The tracking page, sent as the referrer. */
export const TCXFX_PAGE = `${ORIGIN}/feixia/html/seach/index.html`;
/** The verify code picture, which opens the session its code is kept in. */
export const TCXFX_CAPTCHA = `${ORIGIN}/app/thirdparty/interface.do?cmd=100108`;
/** Where the page posts the number and the code. */
export const TCXFX_SEARCH = `${ORIGIN}/app/api/interface.do?cmd=100201`;
const ACCEPT = 'application/json, text/javascript, */*; q=0.01';
// Four digits.
const ANSWER = /^\d{4}$/;
// Pictures per lookup. Each code answers one search, and the shared model reads nearly every picture.
const PICTURES = 4;
// Time one more picture needs: the picture, reading it and the search.
const PICTURE_MS = 4_000;
const DEFAULT_BUDGET_MS = 25_000;
type Solver = (image: Uint8Array, signal: AbortSignal) => Promise<string>;

export class TcxfxTracker {
  private readonly ocr = new TcxfxOcr();
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; solveCaptcha?: Solver } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeTcxfxNumber(raw);
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const left = () => {
        signal.throwIfAborted(); const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        return remaining;
      };
      const request = async (fetcher: typeof fetch, url: string, body?: string): Promise<unknown> => {
        const { response, bytes } = await fetchBounded(url, { method: 'POST', signal, ...(body ? { body } : {}),
          headers: { Accept: ACCEPT, Referer: TCXFX_PAGE, 'User-Agent': userAgentOf(this.options.userAgent), 'X-Requested-With': 'XMLHttpRequest',
            ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {}) } },
        { provider: PROVIDER, timeoutMs: left(), maxBytes: TCXFX_MAX_BYTES, fetcher, redirect: 'manual',
          allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410, 429] });
        if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
        if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
        if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking service moved`, { status: response.status });
        return tcxfxJson(decodeText(bytes));
      };
      try {
        let refused = 0, unread = 0;
        for (let picture = 0; picture < PICTURES; picture++) {
          if (picture && left() < PICTURE_MS) break;
          // Each picture opens a session of its own: a code answers one search, right or wrong.
          const fetcher = makeFetchCookie(this.options.fetcher ?? fetch, new CookieJar());
          const image = tcxfxPicture(await request(fetcher, TCXFX_CAPTCHA));
          const code = await (this.options.solveCaptcha ?? this.ocr.solve.bind(this.ocr))(image, signal);
          // A reading that is not four digits is not sent: a new picture costs less than a refused search.
          if (!ANSWER.test(code)) { unread++; continue; }
          const reply = await request(fetcher, TCXFX_SEARCH, new URLSearchParams({ number, validateCode: code }).toString());
          if (tcxfxCodeRefused(reply)) { refused++; continue; }
          return parseTcxfx(reply, number);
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
  const tracker = new TcxfxTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: CARRIER, recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
