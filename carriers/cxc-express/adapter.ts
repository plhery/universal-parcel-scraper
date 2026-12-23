/**
 * CXC Express (CXC快遞中心有限公司), a Hong Kong courier. Its tracking page at `cxc.com.hk/track` asks
 * `GET /api/captcha/generate` for a four-character picture code, then posts the number with the code to
 * `POST /api/track/order_track`, which answers a stream of `event: track` messages. The shared text model reads the
 * picture; a refused code takes a new picture.
 */
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { paused } from '../../core/runner/pause.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { CxcExpressOcr } from './ocr.js';
import { CARRIER, CXC_MAX_BYTES, cxcCodeRefused, cxcPicture, normalizeCxcNumber, parseCxcReply, PROVIDER } from './parser.js';

export { cxcCodeRefused, cxcMessages, cxcPicture, normalizeCxcNumber, parseCxcReply } from './parser.js';

const ORIGIN = 'https://cxc.com.hk';
/** The tracking page, sent as the referrer. */
export const CXC_PAGE = `${ORIGIN}/track`;
/** The picture code, with the id the search names it by. */
export const CXC_CAPTCHA = `${ORIGIN}/api/captcha/generate`;
/** Where the page posts the number and the code. */
export const CXC_SEARCH = `${ORIGIN}/api/track/order_track`;
// Four letters or digits; the tracker accepts them in either case.
const ANSWER = /^[A-Za-z0-9]{4}$/;
// Pictures per lookup. Each code answers one search, and the shared model reads most pictures.
const PICTURES = 4;
// The tracker refuses a right code sent back within about half a second of its picture.
const ANSWER_AFTER_MS = 1_000;
// Time one more picture needs: the picture, reading it, the wait and the search.
const PICTURE_MS = 4_000;
const DEFAULT_BUDGET_MS = 25_000;
type Solver = (image: Uint8Array, signal: AbortSignal) => Promise<string>;

export class CxcExpressTracker {
  private readonly ocr = new CxcExpressOcr();
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; solveCaptcha?: Solver } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCxcNumber(raw);
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const left = () => {
        signal.throwIfAborted();
        const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        return remaining;
      };
      const request = async (url: string, body?: string): Promise<string> => {
        const { response, bytes } = await fetchBounded(url, {
          method: body ? 'POST' : 'GET', signal, ...(body ? { body } : {}),
          headers: { Accept: body ? 'text/event-stream, application/json' : 'application/json, text/plain, */*', Referer: CXC_PAGE,
            'User-Agent': userAgentOf(this.options.userAgent), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        }, { provider: PROVIDER, timeoutMs: left(), maxBytes: CXC_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
          allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410, 429] });
        if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
        if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
        if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking service moved`, { status: response.status });
        return decodeText(bytes, 'utf-8');
      };
      let refused = 0, unread = 0;
      for (let picture = 0; picture < PICTURES; picture++) {
        if (picture && left() < PICTURE_MS) break;
        const { id, image } = cxcPicture(await request(CXC_CAPTCHA));
        const shown = performance.now();
        const code = await (this.options.solveCaptcha ?? this.ocr.solve.bind(this.ocr))(image, signal);
        // A reading that is not four characters is not sent: a new picture costs less than a refused search.
        if (!ANSWER.test(code)) { unread++; continue; }
        await paused(ANSWER_AFTER_MS - (performance.now() - shown), signal);
        const reply = await request(CXC_SEARCH, JSON.stringify({ orderCodes: [number], orderCode: number, captchaId: id, captcha: code }));
        if (cxcCodeRefused(reply)) { refused++; continue; }
        return parseCxcReply(reply, number);
      }
      throw new ChallengeError(PROVIDER, `${PROVIDER} picture code unsolved: ${refused} refused, ${unread} unread`);
    } }]);
  }

  close() { return this.ocr.close(); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CxcExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: CARRIER, recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
