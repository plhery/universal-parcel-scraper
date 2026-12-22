import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps, type StepContext } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { normalizeXpressbeesNumber, parseXpressbees, parseXpressbeesSite } from './parser.js';

const PROVIDER = 'Xpressbees';
const MAX_BYTES = 1_000_000;
// The history request of xpressbees.com's tracking page. Its search asks for an ALTCHA answer;
// this one asks for none, but fails without the page's own address as referrer.
export const SITE_ENDPOINT = 'https://www.xpressbees.com/api/tracking';
export const SITE_PAGE = 'https://www.xpressbees.com/shipment/tracking';
// The deployed shipmentv2.xpressbees.com public tracking client names this
// origin, despite its UAT hostname. No seller login or token is required.
export const SELLER_ENDPOINT = 'https://xb-ucp-wallet-api-uat.xbees.in/api/v1/webhookTracking/find';

export class XpressbeesTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(url: string, init: RequestInit, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    try {
      const { bytes } = await fetchBounded(url, { ...init, signal, headers: { Accept: 'application/json',
        'User-Agent': userAgentOf(this.options.userAgent), ...init.headers } }, {
        provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: MAX_BYTES, fetcher: this.options.fetcher });
      return parseJsonBytes(bytes, PROVIDER);
    } catch (error) {
      if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) throw new TransportError(PROVIDER, 'Xpressbees tracking endpoint is unavailable', { cause: error });
      throw error;
    }
  }

  async fetch(raw: string, context: TrackingContext = {}, steps: { seller: boolean } = { seller: true }): Promise<CarrierResult> {
    const number = normalizeXpressbeesNumber(raw);
    const site = async (signal: AbortSignal, timeoutMs: number) => parseXpressbeesSite(
      await this.read(`${SITE_ENDPOINT}/${number}`, { headers: { Referer: SITE_PAGE } }, signal, timeoutMs), number);
    return runSteps({ carrier: 'xpressbees', signal: context.signal, budgetMs: context.budgetMs ?? 15_000,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }: StepContext) => site(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => site(signal, firstAttemptMs(remainingMs))),
      // The seller platform's feed answers its own sellers' waybills when the page fails.
      // A waybill it does not have leaves the page's failure as the answer.
      { id: 'seller', enabled: steps.seller, run: async ({ signal, remainingMs, previousError }: StepContext) => {
        try {
          return parseXpressbees(await this.read(SELLER_ENDPOINT, { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ AWBNO: number }) }, signal, remainingMs), number);
        } catch (error) {
          throw error instanceof IndeterminateError && previousError ? previousError : error;
        }
      } },
    ]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new XpressbeesTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'xpressbees', recordsSteps: true, steps: ['direct', 'retry', 'seller'], track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context, { seller: false }), () => accepted(() => normalizeXpressbeesNumber(number))) };
};
