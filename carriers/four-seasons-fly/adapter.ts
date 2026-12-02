import makeFetchCookie from 'fetch-cookie';
import { CookieJar } from 'tough-cookie';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { sendsThrough } from '../../core/transport/transportOf.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { FOUR_SEASONS_MAX_BYTES, fourSeasonsJigsawAnswer, normalizeFourSeasonsNumber, parseFourSeasonsReply, PROVIDER } from './parser.js';

/** Four Seasons Fly's tracking page and the lookup it posts to, over plain HTTP: the site serves no HTTPS. */
export const PAGE = 'http://www.fourseasonsfly.net/tracking';
export const LOOKUP = 'http://www.fourseasonsfly.net/tracking/query0506.json';
// The jigsaw answers the server may ask for in one lookup: the position it keeps, then a new one if it drew one.
const MAX_ANSWERS = 2;
const PAGE_MAX_BYTES = 256 * 1024;
const STATUSES = [301, 302, 303, 307, 308, 403, 404, 405, 410, 429, 500, 502, 503, 504];

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeFourSeasonsNumber(raw);
    // The jigsaw's answer belongs to the session the server keeps behind its cookie.
    const jar = new CookieJar();
    const fetcher = sendsThrough(makeFetchCookie(this.options.fetcher ?? fetch, jar), this.options.fetcher);
    const userAgent = userAgentOf(this.options.userAgent);
    let answer: string | null = null;
    let opened = false;
    const refused = (status: number): void => {
      if (status === 429) throw new RateLimitedError(PROVIDER);
      if (status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the lookup`, { status: 403 });
      // The page and the lookup answer with 200; an error, a redirect or a missing route is a tracker out of service.
      if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    };

    /** The tracking page, which opens the session the lookup needs: without one, it redirects to the site's error page. */
    const open = async (signal: AbortSignal, timeoutMs: number): Promise<void> => {
      const { response } = await fetchBounded(PAGE, { method: 'GET', signal,
        headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgent } },
      { provider: PROVIDER, fetcher, maxBytes: PAGE_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual', allowHttpStatuses: STATUSES });
      signal.throwIfAborted();
      refused(response.status);
      opened = true;
    };

    /** The number asked alone, as the page posts it, with the jigsaw's position when the server asked for it. */
    const read = async (signal: AbortSignal, timeoutMs: number, drawRand: string): Promise<CarrierResult> => {
      answer = null;
      const deadline = Date.now() + timeoutMs;
      if (!opened) await open(signal, timeoutMs / 2);
      const { response, bytes } = await fetchBounded(LOOKUP, {
        method: 'POST',
        signal,
        headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest', Referer: PAGE, 'User-Agent': userAgent },
        body: new URLSearchParams({ transportNo: number, drawRand }).toString(),
      }, { provider: PROVIDER, fetcher, maxBytes: FOUR_SEASONS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(deadline - Date.now())), redirect: 'manual',
        allowHttpStatuses: STATUSES });
      signal.throwIfAborted();
      refused(response.status);
      const text = decodeText(bytes, 'utf-8');
      answer = fourSeasonsJigsawAnswer(text);
      return parseFourSeasonsReply(text, number);
    };

    try {
      return await runSteps({ carrier: 'four-seasons-fly', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
        recorder: this.options.recorder ?? NOOP_RECORDER }, [
        { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs), '') },
        // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
        networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs, '')),
        // The jigsaw is checked against the position the server sends with code -1, so the lookup sends it back in
        // the same session, as the page does once the slider is dropped there.
        { id: 'captcha', recovers: (error) => error instanceof ChallengeError && answer !== null,
          run: async ({ signal, remainingMs }) => {
            const deadline = Date.now() + remainingMs;
            for (let turn = 0; turn < MAX_ANSWERS && answer !== null; turn += 1) {
              try {
                return await read(signal, deadline - Date.now(), answer);
              } catch (error) {
                if (!(error instanceof ChallengeError) || answer === null) throw error;
              }
            }
            throw new ChallengeError(PROVIDER, `${PROVIDER} kept asking for its jigsaw`, { reason: 'verification_refused' });
          } },
      ]);
    } finally {
      await jar.removeAllCookies();
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'four-seasons-fly', recordsSteps: true, steps: ['direct', 'retry', 'captcha'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeFourSeasonsNumber(number))),
  };
};
