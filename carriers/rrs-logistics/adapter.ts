import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { RrsLogisticsOcr } from './ocr.js';
import { normalizeRrsNumber, parseRrsReply, PROVIDER, refusesRrsCode, RRS_MAX_BYTES } from './parser.js';

export { normalizeRrsNumber, parseRrsReply } from './parser.js';

const ORIGIN = 'https://www.rrswl.com';
/** The order search page, sent as the referrer. */
export const RRS_PAGE = `${ORIGIN}/order/searchLishi`;
/** The picture code; its reply opens the session the code is kept in. */
export const RRS_CAPTCHA = `${ORIGIN}/user/orderSearchCode`;
/** Where the page posts the number and the code. */
export const RRS_LOOKUP = `${ORIGIN}/order/searchOrder`;
/** The page's request for one number: an empty type and the code. */
export const rrsRequest = (number: string, code: string) => new URLSearchParams({ ordercode: number, type: '', verificationcode: code }).toString();
// The page asks for four digits.
const ANSWER = /^\d{4}$/;
// Pictures per lookup. The shared model reads most of them, so four leave room for misreadings.
const PICTURES = 4;
// Time one more picture needs: the picture, reading it and the lookup.
const PICTURE_MS = 5_000;
const PICTURE_MAX_BYTES = 50_000;
const COOKIE = /^([A-Za-z0-9_.-]{1,64})=([^;\s]{1,512})/;
const DEFAULT_BUDGET_MS = 25_000;
type Solver = (image: Uint8Array, signal: AbortSignal) => Promise<string>;

export class RrsLogisticsTracker {
  private readonly ocr = new RrsLogisticsOcr();
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; solveCaptcha?: Solver } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeRrsNumber(raw);
    return runSteps({ carrier: 'rrs-logistics', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const left = () => {
        signal.throwIfAborted();
        const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        return remaining;
      };
      // The session's cookies, kept from every reply as a browser would.
      const cookies = new Map<string, string>();
      const request = async (url: string, maxBytes: number, accept: string, body?: string) => {
        const { response, bytes } = await fetchBounded(url, { signal, ...(body ? { method: 'POST', body } : {}),
          headers: { Accept: accept, Referer: RRS_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
            ...(cookies.size ? { Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
            ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' } : {}) } },
        { provider: PROVIDER, timeoutMs: left(), maxBytes, fetcher: this.options.fetcher, redirect: 'manual',
          allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 405, 410, 429] });
        for (const header of response.headers.getSetCookie()) {
          const cookie = COOKIE.exec(header);
          if (cookie) cookies.set(cookie[1]!, cookie[2]!);
        }
        if (response.status === 429) throw new RateLimitedError(PROVIDER);
        if ([401, 403, 405].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
        if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} order search moved`, { status: response.status });
        return { response, bytes };
      };
      let refused = 0, unread = 0;
      for (let picture = 0; picture < PICTURES; picture++) {
        if (picture && left() < PICTURE_MS) break;
        const issued = await request(RRS_CAPTCHA, PICTURE_MAX_BYTES, 'image/avif,image/webp,image/*,*/*;q=0.8');
        if (!/^image\/jpeg/i.test(issued.response.headers.get('content-type') ?? '')) {
          throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid picture code`);
        }
        const code = await (this.options.solveCaptcha ?? this.ocr.solve.bind(this.ocr))(issued.bytes, signal);
        // A reading that is not four digits is not sent: a new picture costs less than a refused lookup.
        if (!ANSWER.test(code)) { unread++; continue; }
        const answer = await request(RRS_LOOKUP, RRS_MAX_BYTES, 'application/json, text/javascript, */*; q=0.01', rrsRequest(number, code));
        const body = decodeText(answer.bytes, 'utf-8');
        if (refusesRrsCode(body)) { refused++; continue; }
        return parseRrsReply(body, number);
      }
      throw new ChallengeError(PROVIDER, `${PROVIDER} picture code unsolved: ${refused} refused, ${unread} unread`);
    } }]);
  }

  close() { return this.ocr.close(); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new RrsLogisticsTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'rrs-logistics', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
