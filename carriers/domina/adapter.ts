import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/index.js';
import { DOMINA_MAX_BYTES, isUnknownGuide, normalizeDominaNumber, parseDominaReply, PROVIDER } from './parser.js';

/** Domina's tracker and the service its page reads, over HTTPS. */
export const PAGE = 'https://tracking.domina.com.co/';
export const CAPTCHA = 'https://trackingbk.infokairos.com.co/api/v1/captcha';
export const LOOKUP = 'https://trackingbk.infokairos.com.co/api/v1/tracking';
// The service's firewall refuses a client that does not name a browser.
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
// The CAPTCHA's answer, base64-encoded in the cookie the service sets with the picture.
const CAPTCHA_COOKIE = /^captcha=([A-Za-z0-9+/]{4,64}={0,2})$/u;
const ANSWER = /^[A-Za-z0-9]{3,12}$/u;
const HEADERS = { Accept: 'application/json, text/plain, */*', Origin: 'https://tracking.domina.com.co', Referer: PAGE,
  'User-Agent': BROWSER_USER_AGENT };
const OPTIONS = { provider: PROVIDER, maxBytes: DOMINA_MAX_BYTES, redirect: 'manual' as const,
  allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] };

const decoded = (value: string) => {
  try {
    return atob(value);
  } catch {
    return '';
  }
};

/** The `captcha` cookie the picture comes with, and the answer it holds. */
function captchaOf(response: Response): { cookie: string; answer: string } {
  for (const header of response.headers.getSetCookie()) {
    const cookie = header.split(';', 1)[0]!.trim();
    const value = CAPTCHA_COOKIE.exec(cookie)?.[1];
    const answer = value ? decoded(value) : '';
    if (ANSWER.test(answer)) return { cookie, answer };
  }
  throw new IndeterminateError(PROVIDER, `${PROVIDER} gave no CAPTCHA`);
}

/** An HTTP answer other than the lookup's: a rate limit, or the firewall or a moved route. */
function unavailable(status: number): never {
  if (status === 429) throw new RateLimitedError(PROVIDER);
  throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder } = {}) {}

  /** One lookup as the page makes it: a CAPTCHA, then the guía with its answer and cookie. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const picture = await fetchBounded(CAPTCHA, { method: 'GET', signal, headers: HEADERS },
      { ...OPTIONS, fetcher: this.options.fetcher, timeoutMs: left() });
    if (picture.response.status !== 200) unavailable(picture.response.status);
    const { cookie, answer } = captchaOf(picture.response);

    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { ...HEADERS, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ captcha: answer, trackingId: number }),
    }, { ...OPTIONS, fetcher: this.options.fetcher, timeoutMs: left() });
    const body = decodeText(bytes, 'utf-8');
    // An unknown guía is the one 404 the service gives with its own message; another is a moved route.
    if (response.status === 404 && isUnknownGuide(body)) throw new NotFoundError(PROVIDER);
    if (response.status !== 200) unavailable(response.status);
    return parseDominaReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeDominaNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try with a new CAPTCHA: the first gets half of the budget.
    return runSteps({ carrier: 'domina', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder });
  return {
    id: 'domina', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeDominaNumber(number))),
  };
};
