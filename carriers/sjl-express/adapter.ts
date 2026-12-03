import makeFetchCookie from 'fetch-cookie';
import { CookieJar } from 'tough-cookie';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { normalizeSjlNumber, parseSjlReply, PROVIDER, SJL_MAX_BYTES } from './parser.js';

export { normalizeSjlNumber, parseSjlReply } from './parser.js';

const ORIGIN = 'https://sjlexpress.com';
/** The tracking page, sent as the referrer. */
export const SJL_PAGE = `${ORIGIN}/tracking`;
/** The picture code, which opens the session it is kept in. */
export const SJL_CAPTCHA = `${ORIGIN}/api/searchs/captcha`;
/** Where the page posts the number and the code. */
export const SJL_LOOKUP = `${ORIGIN}/api/searchs`;
const SVG = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/]+={0,2})$/;
const GLYPH = /<text\b[^>]*\bx="(\d+(?:\.\d+)?)"[^>]*>([A-Za-z0-9])<\/text>/g;
const ANSWER = /^[A-Za-z0-9]{4,6}$/;
// A spent or wrong code.
const REFUSED_CODE = 50;
// Pictures per lookup. Each code is good for one lookup, and the picture spells it, so a second is for a lost race.
const PICTURES = 2;
const DEFAULT_BUDGET_MS = 20_000;

/** The code an SVG picture spells: its text characters, left to right. */
export function readSjlCode(svg: string): string {
  const glyphs = [...svg.matchAll(GLYPH)].map((match) => [Number(match[1]), match[2]!] as const).sort((a, b) => a[0] - b[0]);
  const code = glyphs.map(([, character]) => character).join('');
  return ANSWER.test(code) ? code : '';
}

export class SjlExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSjlNumber(raw);
    return runSteps({ carrier: 'sjl-express', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const left = () => {
        signal.throwIfAborted();
        const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        return remaining;
      };
      const request = async (fetcher: typeof fetch, url: string, maxBytes: number, body?: string) => {
        const { response, bytes } = await fetchBounded(url, { signal, ...(body ? { method: 'POST', body } : {}),
          headers: { Accept: 'application/json, text/plain, */*', Referer: SJL_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
            ...(body ? { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {}) } },
        { provider: PROVIDER, timeoutMs: left(), maxBytes, fetcher, redirect: 'manual',
          allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 405, 410, 429] });
        if (response.status === 429) throw new RateLimitedError(PROVIDER);
        if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
        if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker moved`, { status: response.status });
        return decodeText(bytes, 'utf-8');
      };
      try {
        for (let picture = 0; picture < PICTURES; picture++) {
          // Each picture opens a session of its own.
          const fetcher = makeFetchCookie(this.options.fetcher ?? fetch, new CookieJar());
          let issued: unknown;
          try { issued = JSON.parse(await request(fetcher, `${SJL_CAPTCHA}?_=${Date.now()}`, 32 * 1024)); } catch (error) {
            if (error instanceof SyntaxError) issued = null; else throw error;
          }
          const image = isRecord(issued) && issued.code === 0 && isRecord(issued.data) && typeof issued.data.image === 'string'
            ? SVG.exec(issued.data.image)?.[1] : undefined;
          const code = image ? readSjlCode(new TextDecoder().decode(Uint8Array.from(atob(image), (c) => c.charCodeAt(0)))) : '';
          if (!code) throw new SchemaError(PROVIDER, `${PROVIDER} returned an unreadable picture code`);
          const body = await request(fetcher, SJL_LOOKUP, SJL_MAX_BYTES, new URLSearchParams({ Num: number, CaptchaValue: code, lang: 'en' }).toString());
          let refused = false;
          try {
            const reply: unknown = JSON.parse(body);
            refused = isRecord(reply) && reply.code === REFUSED_CODE;
          } catch { /* the parser names a reply that is not JSON */ }
          if (refused) continue;
          return parseSjlReply(body, number);
        }
        throw new ChallengeError(PROVIDER, `${PROVIDER} refused its picture codes`);
      } catch (error) {
        // Raw transport diagnostics can carry the session cookie.
        if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
        if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
        throw error;
      }
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SjlExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'sjl-express', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
