import { accepted, recognizeFromBrowserLookup, type AdapterEnvironment, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { BROWSER_TIMEOUT_MS, guardedReply } from '../air-france-klm-cargo/browserReply.js';
import { etihadWaybill, NAME, parseEtihad, parseEtihadError, PROVIDER } from './parser.js';

const ORIGIN = 'https://www.etihadcargo.com';

/** The tracker's page of one waybill, and the endpoint that page posts it to. */
export const etihadPageUrl = (waybill: string): string => `${ORIGIN}/en/e-services/shipment-tracking?awb=${waybill}`;
export const ETIHAD_API_URL = `${ORIGIN}/ada-services/eycargo-trackntrace/v1/track-and-trace`;

export class EtihadTracker {
  constructor(private readonly environment: AdapterEnvironment) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const waybill = etihadWaybill(raw);
    return runSteps({ carrier: PROVIDER, recorder: this.environment.recorder, signal: context.signal,
      budgetMs: context.budgetMs ?? BROWSER_TIMEOUT_MS + TRAWL_TRANSPORT_ALLOWANCE_MS }, [
      { id: 'trawl', run: ({ signal, remainingMs }) => guardedReply(this.environment, { provider: PROVIDER, name: NAME, waybill,
        url: etihadPageUrl(waybill), endpoint: ETIHAD_API_URL }, signal, remainingMs, (reply) => {
        if (reply.status === 400) throw parseEtihadError(reply.data()) ?? reply.failure();
        if (reply.status !== 200) throw reply.failure();
        return parseEtihad(reply.data(), waybill);
      }) },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new EtihadTracker(environment);
  return { id: PROVIDER, steps: ['trawl'], recordsSteps: true, track: (input, context) => tracker.fetch(input.number, context),
    // The one step is the browser's, so only browser recognition can ask the airline.
    recognizeWithBrowser: (number, context) => accepted(() => etihadWaybill(number))
      ? recognizeFromBrowserLookup(() => tracker.fetch(number, context)) : Promise.resolve({ known: false, lastActivityAt: null }) };
};
