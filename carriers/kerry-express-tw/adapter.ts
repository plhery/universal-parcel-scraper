import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { KE_MAX_BYTES, normalizeKeNumber, parseKeReply, PROVIDER } from './parser.js';

export { normalizeKeNumber, parseKeReply } from './parser.js';

const ORIGIN = 'https://www.kerryexpress.com.tw';
/** The list page the form leads to, which names the number and is sent as the referrer. */
export const kePage = (number: string) => `${ORIGIN}/tools/positchecking_listForKtj.aspx?searchNumber=${number}`;
/** Where the list page's script posts the number. */
export const KE_LOOKUP = `${ORIGIN}/Handler.aspx`;
const DEFAULT_BUDGET_MS = 15_000;

export class KerryExpressTwTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeKeNumber(raw);
    return runSteps({ carrier: 'kerry-express-tw', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(KE_LOOKUP, { signal, method: 'POST',
        body: new URLSearchParams({ queryId: JSON.stringify(number), Action: 'getKtjData' }).toString(),
        headers: { Accept: 'text/html, */*; q=0.01', Origin: ORIGIN, Referer: kePage(number), 'X-Requested-With': 'XMLHttpRequest',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: remainingMs, maxBytes: KE_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 405, 410, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker moved`, { status: response.status });
      return parseKeReply(decodeText(bytes, 'utf-8'), number);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new KerryExpressTwTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'kerry-express-tw', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
