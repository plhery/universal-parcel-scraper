import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { IBUY_MAX_BYTES, ibuyResult, normalizeIbuyNumber, parseIbuyPage, parseIbuyRelay, PROVIDER } from './parser.js';

export { ibuyResult, normalizeIbuyNumber, parseIbuyPage, parseIbuyRelay } from './parser.js';

/** The waybill lookup the site's search box opens, by its `ydh` query. */
export const IBUY_PAGE = 'https://www.ibuywl.com/yundan/status.php';
/** Where the page's script asks for the courier's rows. */
export const IBUY_RELAY = 'https://www.ibuywl.com/yundan/call/status_ajax.php';
const REDIRECTS = [301, 302, 303, 307, 308];
// The share of the read's time the courier's rows may take, once the page is in.
const RELAY_SHARE = 0.8;

export class IbuyTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async request(url: string, init: RequestInit, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const { response, bytes } = await fetchBounded(url, { ...init, signal, headers: {
      Accept: 'text/html, */*; q=0.01', 'User-Agent': userAgentOf(this.options.userAgent), ...init.headers } },
    { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: IBUY_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 401, 403, 404, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} waybill lookup moved`, { status: response.status });
    return decodeText(bytes, 'utf-8');
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeIbuyNumber(raw);
    const page = `${IBUY_PAGE}?${new URLSearchParams({ ydh: number })}`;
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const started = performance.now();
      const waybill = parseIbuyPage(await this.request(page, { method: 'GET' }, signal, timeoutMs), number);
      if (!waybill.relay) return ibuyResult(waybill);
      // The courier's rows are the id the page names for this waybill. iBuy's own steps and the
      // courier's number stand without them, as a history cut short.
      const left = (timeoutMs - (performance.now() - started)) * RELAY_SHARE;
      let relayed: CarrierEvent[] | null = null;
      if (left >= 1) {
        try {
          relayed = parseIbuyRelay(await this.request(IBUY_RELAY, { method: 'POST',
            body: new URLSearchParams({ lx: 'status_ajax', ydid: waybill.relay }).toString(),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest', Referer: page } },
          signal, left));
        } catch (error) {
          if (signal.aborted) throw error;
        }
      }
      return { ...ibuyResult(waybill, relayed ?? []), ...(relayed ? {} : { history_truncated: true }) };
    };
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of
    // the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'ibuy-logistics', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new IbuyTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'ibuy-logistics', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
