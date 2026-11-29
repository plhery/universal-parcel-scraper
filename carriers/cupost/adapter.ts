import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CUPOST_MAX_BYTES, normalizeCupostNumber, parseCupostPage, PROVIDER } from './parser.js';

export { normalizeCupostNumber, parseCupostPage } from './parser.js';

/** The result page the tracking form on cupost.co.kr opens, for every service. */
export const CUPOST_TRACKER = 'https://www.cupost.co.kr/postbox/delivery/allResult.cupost';
// The page answers an unknown number itself: a redirect or a missing route is a moved page.
const MOVED = [301, 302, 303, 307, 308, 404, 410];
// The host answers only some networks, through which a read can be slow.
const DEFAULT_BUDGET_MS = 20_000;

export class CupostTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeCupostNumber(raw);
    const url = `${CUPOST_TRACKER}?${new URLSearchParams({ invoice_no: number })}`;
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
        Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'ko-KR,ko;q=0.9',
        'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(remainingMs)), maxBytes: CUPOST_MAX_BYTES,
        redirect: 'manual', allowHttpStatuses: MOVED, fetcher: this.options.fetcher });
      if (response.status !== 200) throw new TransportError(PROVIDER, 'CUpost moved its tracking page', { status: response.status });
      return parseCupostPage(decodeText(bytes), number);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CupostTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeCupostNumber(number))),
  };
};
