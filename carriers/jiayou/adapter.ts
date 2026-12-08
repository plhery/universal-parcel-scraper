/**
 * JiaYou Express (佳邮国际), a line from China to Canada. Its tracking page at `jiayouexp.com/inquire`, served over plain
 * HTTP only, asks `GET /api/track/getCaptchaImage?key=` for a picture of four small letters and digits under a key the
 * page makes up, then `GET /api/track/getJyTrackLog` with the number, the key and the code. A code answers one search:
 * a misread one spends its key, so a refused code takes a new key and a new picture. The shared text model reads the
 * picture.
 */
import { randomUUID } from 'node:crypto';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { JiayouOcr } from './ocr.js';
import { CARRIER, JIAYOU_MAX_BYTES, jiayouBrowserCheck, jiayouCodeRefused, normalizeJiayouNumber, parseJiayouReply, PROVIDER } from './parser.js';

export { jiayouBrowserCheck, jiayouCodeRefused, normalizeJiayouNumber, parseJiayouReply } from './parser.js';

const ORIGIN = 'http://www.jiayouexp.com';
/** The tracking page, sent as the referrer. */
export const JIAYOU_PAGE = `${ORIGIN}/inquire`;
/** The picture code, under the key the search names it by. */
export const JIAYOU_CAPTCHA = `${ORIGIN}/api/track/getCaptchaImage`;
/** Where the page asks with the number, the key and the code. */
export const JIAYOU_SEARCH = `${ORIGIN}/api/track/getJyTrackLog`;
// Four small letters or digits.
const ANSWER = /^[a-z0-9]{4}$/;
// Pictures per lookup. The model reads nearly every picture, so a fourth is rarely needed.
const PICTURES = 4;
// Time one more picture needs: the picture, reading it and the search.
const PICTURE_MS = 3_000;
const DEFAULT_BUDGET_MS = 25_000;
// The picture is a 200 by 50 JPEG of about three kilobytes; the reader refuses one over twenty.
const PICTURE_MAX_BYTES = 64 * 1024;
const REDIRECTS = [301, 302, 303, 307, 308];
type Solver = (image: Uint8Array, signal: AbortSignal) => Promise<string>;

export class JiayouTracker {
  private readonly ocr = new JiayouOcr();
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; solveCaptcha?: Solver; newKey?: () => string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeJiayouNumber(raw);
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const left = () => {
        signal.throwIfAborted();
        const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        return remaining;
      };
      const request = async (url: string, accept: string, maxBytes: number) => {
        const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
          Accept: accept, Referer: JIAYOU_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
        } }, { provider: PROVIDER, timeoutMs: left(), maxBytes, fetcher: this.options.fetcher, redirect: 'manual',
          // The search answers an expired key with HTTP 500 and its own message.
          allowHttpStatuses: [...REDIRECTS, 401, 403, 404, 405, 410, 429, 500] });
        if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
        if ([401, 403, 405].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
        return { status: response.status, type: response.headers.get('content-type') ?? '', bytes };
      };
      const picture = async (key: string): Promise<Uint8Array> => {
        const { status, type, bytes } = await request(`${JIAYOU_CAPTCHA}?${new URLSearchParams({ key })}`, 'image/*', PICTURE_MAX_BYTES);
        if (status === 200 && /^image\/jpeg\b/i.test(type)) return bytes;
        if (jiayouBrowserCheck(decodeText(bytes, 'utf-8'))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
        if (status === 200) throw new SchemaError(PROVIDER, `${PROVIDER} returned a picture code that is not a picture`);
        throw new TransportError(PROVIDER, `${PROVIDER} picture code is unavailable`, { status });
      };
      let refused = 0, unread = 0;
      for (let attempt = 0; attempt < PICTURES; attempt++) {
        if (attempt && left() < PICTURE_MS) break;
        const key = this.options.newKey?.() ?? randomUUID();
        const image = await picture(key);
        const code = await (this.options.solveCaptcha ?? this.ocr.solve.bind(this.ocr))(image, signal);
        // A reading that is not four characters is not sent: a new picture costs less than a refused search.
        if (!ANSWER.test(code)) { unread++; continue; }
        const search = `${JIAYOU_SEARCH}?${new URLSearchParams({ code, key, trackingNumber: number })}`;
        const { status, bytes } = await request(search, 'application/json, text/plain, */*', JIAYOU_MAX_BYTES);
        const body = decodeText(bytes, 'utf-8');
        if (jiayouCodeRefused(body)) { refused++; continue; }
        if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking service is unavailable`, { status });
        return parseJiayouReply(body, number);
      }
      throw new ChallengeError(PROVIDER, `${PROVIDER} picture code unsolved: ${refused} refused, ${unread} unread`);
    } }]);
  }

  close() { return this.ocr.close(); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new JiayouTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeJiayouNumber(number))),
  };
};
