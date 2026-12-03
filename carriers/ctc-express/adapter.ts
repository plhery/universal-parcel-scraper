import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, IndeterminateError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { CtcExpressOcr } from './ocr.js';
import { CTC_MAX_BYTES, normalizeCtcNumber, parseCtcReply, PROVIDER } from './parser.js';

export { normalizeCtcNumber, parseCtcReply } from './parser.js';

/** The tracking page, sent as the origin and referrer. */
export const CTC_PAGE = 'https://a.ctc-expresstms2.com.tw/';
const API = 'https://m.ctc-expresstms2.com.tw/api/v1';
/** The picture code and the session it is kept in. */
export const CTC_CAPTCHA = `${API}/public/rucaptcha`;
/** Where the page posts the number, the code and the session. */
export const CTC_LOOKUP = `${API}/public/shipment_logs`;
const SESSION = /^[a-f0-9]{16,64}$/;
const PICTURE = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;
// Rucaptcha's codes are letters and digits, compared without case.
const ANSWER = /^[a-z0-9]{4}$/;
const REFUSED_CODE = /驗證碼/u;
// Pictures per lookup. The shared model reads about two in three, so five leave room for misreadings.
const PICTURES = 5;
// Time one more picture needs: the picture, reading it and the lookup.
const PICTURE_MS = 4_000;
const DEFAULT_BUDGET_MS = 25_000;
type Solver = (image: Uint8Array, signal: AbortSignal) => Promise<string>;

export class CtcExpressTracker {
  private readonly ocr = new CtcExpressOcr();
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; solveCaptcha?: Solver } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCtcNumber(raw);
    return runSteps({ carrier: 'ctc-express', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const left = () => {
        signal.throwIfAborted();
        const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        return remaining;
      };
      const request = async (url: string, maxBytes: number, body?: string) => {
        const { response, bytes } = await fetchBounded(url, { signal, ...(body ? { method: 'POST', body } : {}),
          headers: { Accept: 'application/json, text/plain, */*', Origin: CTC_PAGE.slice(0, -1), Referer: CTC_PAGE,
            'User-Agent': userAgentOf(this.options.userAgent), ...(body ? { 'Content-Type': 'application/json' } : {}) } },
        { provider: PROVIDER, timeoutMs: left(), maxBytes, fetcher: this.options.fetcher, redirect: 'manual',
          allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 410, 422, 429] });
        if (response.status === 429) throw new RateLimitedError(PROVIDER);
        if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
        return { status: response.status, text: decodeText(bytes, 'utf-8') };
      };
      let refused = 0, unread = 0;
      for (let picture = 0; picture < PICTURES; picture++) {
        if (picture && left() < PICTURE_MS) break;
        const issued = await request(CTC_CAPTCHA, 64 * 1024);
        if (issued.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} picture code is unavailable`, { status: issued.status });
        let captcha: unknown;
        try { captcha = JSON.parse(issued.text); } catch { captcha = null; }
        const session = isRecord(captcha) && typeof captcha.session_id === 'string' ? captcha.session_id : '';
        const image = isRecord(captcha) && typeof captcha.rucaptcha_image === 'string' ? PICTURE.exec(captcha.rucaptcha_image)?.[1] : undefined;
        if (!SESSION.test(session) || !image) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid picture code`);
        const code = (await (this.options.solveCaptcha ?? this.ocr.solve.bind(this.ocr))(Uint8Array.from(atob(image), (character) => character.charCodeAt(0)), signal)).toLowerCase();
        // A reading that is not four letters and digits is not sent: a new picture costs less than a refused lookup.
        if (!ANSWER.test(code)) { unread++; continue; }
        const answer = await request(CTC_LOOKUP, CTC_MAX_BYTES, JSON.stringify({ data: { barcode: number, _rucaptcha: code, session_id: session } }));
        if (answer.status === 422) {
          let message: unknown;
          try { message = (JSON.parse(answer.text) as { message?: unknown }).message; } catch { message = null; }
          if (typeof message === 'string' && REFUSED_CODE.test(message)) { refused++; continue; }
          throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
        }
        if (answer.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: answer.status });
        return parseCtcReply(answer.text, number);
      }
      throw new ChallengeError(PROVIDER, `${PROVIDER} picture code unsolved: ${refused} refused, ${unread} unread`);
    } }]);
  }

  close() { return this.ocr.close(); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CtcExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'ctc-express', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
