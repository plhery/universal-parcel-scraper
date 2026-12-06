import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { paused } from '../../core/runner/pause.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeBlueDartNumber, parseBlueDart } from './parser.js';

const ENDPOINT = 'https://www.bluedart.com/trackdartresultthirdparty';
// The site's balancer can send most requests to members that answer every page with an empty 200,
// or with a 404, for known and unknown numbers alike, while another member answers in full; its
// member cookie keeps a client on the member it names. Such a member closes the connection after
// its empty page, so the next request on it can fail. A lookup asks again while its budget allows,
// and the tracker sends the cookie of the last full answer with the next lookups, until that member
// fails too. Only 404s, a few in a row with no other answer, say the endpoint is gone.
const MEMBER = /^BIGipServer[^=;]*=[^;]*/;
const EMPTY_TRIES = 12;
const MISSING_TRIES = 4;
const EMPTY_PAUSE_MS = 200;
const EMPTY_RETRY_MIN_MS = 1_000;

export class BlueDartTracker {
  #member: string | undefined;
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}
  fetch(raw: string, context: TrackingContext = {}) {
    const number = normalizeBlueDartNumber(raw);
    return runSteps({ carrier: 'blue-dart', budgetMs: context.budgetMs ?? 15_000,
      signal: context.signal, recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      let emptied = false;
      let missing: UpstreamHttpError | undefined;
      let missed = 0;
      for (let tries = 0; tries < EMPTY_TRIES; tries++) {
        if (tries) {
          if (deadline - performance.now() < EMPTY_RETRY_MIN_MS) break;
          if (!await paused(EMPTY_PAUSE_MS, signal)) signal.throwIfAborted();
        }
        const member = this.#member;
        let reply: { response: Response; bytes: Uint8Array };
        try { reply = await fetchBounded(`${ENDPOINT}?trackFor=0&trackNo=${number}`, {
          headers: { Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent), ...(member ? { Cookie: member } : {}) }, signal,
        }, { provider: 'Blue Dart', timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), maxBytes: 1_000_000, fetcher: this.options.fetcher }); }
        catch (error) {
          if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) {
            missing = error;
            if (!emptied && ++missed >= MISSING_TRIES) break;
            if (this.#member === member) this.#member = undefined;
            continue;
          }
          if ((emptied || missing) && error instanceof UpstreamNetworkError) continue;
          throw error;
        }
        const html = decodeText(reply.bytes);
        if (html.trim()) {
          this.#member = reply.response.headers.getSetCookie().map(header => MEMBER.exec(header)?.[0]).find(Boolean) ?? member;
          return parseBlueDart(html, number);
        }
        emptied = true;
        if (this.#member === member) this.#member = undefined;
      }
      if (missing && !emptied) throw new TransportError('Blue Dart', 'Blue Dart tracking endpoint is unavailable', { cause: missing });
      throw new IndeterminateError('Blue Dart', missing ? 'Blue Dart returned empty and missing pages' : 'Blue Dart returned an empty page');
    } }]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new BlueDartTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'blue-dart', recordsSteps: true, steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeBlueDartNumber(number))),
  };
};
