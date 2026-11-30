import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, LION_QUEEN_MAX_BYTES, normalizeLionQueenNumber, parseLionQueen, PROVIDER } from './parser.js';

/** The lookup behind the tracking page Lion Queen's site links to, on a bare address that answers plain HTTP only. */
export const LION_QUEEN_API = 'http://120.77.151.112:16832/ws/track/api/for/company';

const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

export class LionQueenTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeLionQueenNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      // The page's own request: the numbers as a JSON list, with no session, token or account.
      const { response, bytes } = await fetchBounded(LION_QUEEN_API, { method: 'POST', signal,
        body: JSON.stringify({ orderNumberList: [number] }), headers: {
          Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
        } }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: LION_QUEEN_MAX_BYTES,
        timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 404, 405, 410] });
      // An unknown number is HTTP 200 too; anything else is a moved route or a refused request.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'Lion Queen tracking lookup is unavailable', { status: response.status });
      const body = decodeText(bytes);
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Lion Queen answered with a browser check');
      let payload: unknown;
      try {
        payload = JSON.parse(body.replace(/^\uFEFF/, ''));
      } catch {
        throw new SchemaError(PROVIDER, 'Lion Queen returned an invalid tracking response');
      }
      return parseLionQueen(payload, number);
    };
    // A request that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LionQueenTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeLionQueenNumber(number))),
  };
};
