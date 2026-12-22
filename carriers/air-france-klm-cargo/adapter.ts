import { accepted, recognizeFromBrowserLookup, type AdapterEnvironment, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { NotFoundError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { BROWSER_TIMEOUT_MS, guardedReply } from './browserReply.js';
import { airFranceKlmWaybill, NAME, parseAirFranceKlm, PROVIDER } from './parser.js';

const ORIGIN = 'https://www.afklcargo.com';

/** The tracker's page of one waybill, and the request that page sends. */
export const airFranceKlmPageUrl = (waybill: string): string => `${ORIGIN}/mycargo/shipment/detail/${waybill}`;
export const airFranceKlmApiUrl = (waybill: string): string => `${ORIGIN}/mycargo/api/tnt-api/shipments/${waybill}`;

export class AirFranceKlmTracker {
  constructor(private readonly environment: AdapterEnvironment) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const waybill = airFranceKlmWaybill(raw);
    return runSteps({ carrier: PROVIDER, recorder: this.environment.recorder, signal: context.signal,
      budgetMs: context.budgetMs ?? BROWSER_TIMEOUT_MS + TRAWL_TRANSPORT_ALLOWANCE_MS }, [
      { id: 'trawl', run: ({ signal, remainingMs }) => guardedReply(this.environment, { provider: PROVIDER, name: NAME, waybill,
        url: airFranceKlmPageUrl(waybill), endpoint: airFranceKlmApiUrl(waybill) }, signal, remainingMs, (reply) => {
        // "No information available for this AWB", as the page reads both.
        if (reply.status === 412 || reply.status === 404) throw new NotFoundError(PROVIDER, `${NAME} has no information on this waybill`);
        if (reply.status !== 200) throw reply.failure();
        return parseAirFranceKlm(reply.data(), waybill);
      }) },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AirFranceKlmTracker(environment);
  return { id: PROVIDER, steps: ['trawl'], recordsSteps: true, track: (input, context) => tracker.fetch(input.number, context),
    // The one step is the browser's, so only browser recognition can ask the airline.
    recognizeWithBrowser: (number, context) => accepted(() => airFranceKlmWaybill(number))
      ? recognizeFromBrowserLookup(() => tracker.fetch(number, context)) : Promise.resolve({ known: false, lastActivityAt: null }) };
};
