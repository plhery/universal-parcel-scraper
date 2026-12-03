import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { AnntoOcr } from './ocr.js';
import { ANNTO_MAX_BYTES, normalizeAnntoNumber, parseAnntoReply, PROVIDER, wantsAnntoCode } from './parser.js';

export { normalizeAnntoNumber, parseAnntoReply } from './parser.js';

/** The order page, whose waybill query the adapter follows, sent as the referrer. */
export const ANNTO_PAGE = 'https://www.annto.com/order';
const API = 'https://anapi.annto.com/api-lots/public';
/** The page's query for one number, with the picture code's message and answer once it asks one. */
export const anntoLookup = (number: string, messageId = '', code = '') =>
  `${API}/waybill/tracking/portal?${new URLSearchParams({ keyword: number, messageId, code })}`;
/** The picture code: a message id and the picture, as a data address. */
export const ANNTO_CAPTCHA = `${API}/check/captcha/pic`;
// The codes are four letters, drawn in capitals.
const ANSWER = /^[A-Za-z]{4}$/;
const PICTURE = /^data:image\/jpe?g;base64,([A-Za-z0-9+/]{100,70000}={0,2})$/;
// Pictures per lookup. The shared model reads most of them, so four leave room for misreadings.
const PICTURES = 4;
// Time one more picture needs: the picture, reading it and the query.
const PICTURE_MS = 5_000;
const DEFAULT_BUDGET_MS = 25_000;
type Solver = (image: Uint8Array, signal: AbortSignal) => Promise<string>;

/** The picture code's message id and JPEG bytes. */
function readPicture(body: string): { messageId: string; bytes: Uint8Array } {
  let reply: unknown;
  try { reply = JSON.parse(body); } catch { reply = null; }
  const data = isRecord(reply) && reply.code === '0' && isRecord(reply.data) ? reply.data : null;
  const messageId = data && typeof data.messageId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(data.messageId) ? data.messageId : '';
  const picture = data && typeof data.picture === 'string' ? PICTURE.exec(data.picture) : null;
  if (!messageId || !picture) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid picture code`);
  return { messageId, bytes: Uint8Array.from(atob(picture[1]!), (char) => char.charCodeAt(0)) };
}

export class AnntoTracker {
  private readonly ocr = new AnntoOcr();
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; solveCaptcha?: Solver } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAnntoNumber(raw);
    return runSteps({ carrier: 'annto', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const left = () => {
        signal.throwIfAborted();
        const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        return remaining;
      };
      const ask = async (url: string) => {
        const { response, bytes } = await fetchBounded(url, { signal,
          headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://www.annto.com', Referer: ANNTO_PAGE,
            'User-Agent': userAgentOf(this.options.userAgent) } },
        { provider: PROVIDER, timeoutMs: left(), maxBytes: ANNTO_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
          allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 405, 410, 429] });
        if (response.status === 429) throw new RateLimitedError(PROVIDER);
        if ([401, 403, 405].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
        if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} waybill query moved`, { status: response.status });
        return decodeText(bytes, 'utf-8');
      };
      const first = await ask(anntoLookup(number));
      if (!wantsAnntoCode(first)) return parseAnntoReply(first, number);
      // After frequent lookups the query asks a picture code, as the page does.
      let refused = 0, unread = 0;
      for (let picture = 0; picture < PICTURES; picture++) {
        if (left() < PICTURE_MS) break;
        const { messageId, bytes } = readPicture(await ask(ANNTO_CAPTCHA));
        const code = await (this.options.solveCaptcha ?? this.ocr.solve.bind(this.ocr))(bytes, signal);
        // A reading that is not four letters is not sent: a new picture costs less than a refused query.
        if (!ANSWER.test(code)) { unread++; continue; }
        const body = await ask(anntoLookup(number, messageId, code.toUpperCase()));
        if (wantsAnntoCode(body)) { refused++; continue; }
        return parseAnntoReply(body, number);
      }
      throw new ChallengeError(PROVIDER, `${PROVIDER} picture code unsolved: ${refused} refused, ${unread} unread`);
    } }]);
  }

  close() { return this.ocr.close(); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AnntoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'annto', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
