import { accepted, recognizeFromBrowserLookup, type AdapterEnvironment, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, NotFoundError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { airFranceKlmWaybill, NAME, parseAirFranceKlm, PROVIDER } from './parser.js';

const ORIGIN = 'https://www.afklcargo.com';
const BROWSER_TIMEOUT_MS = 40_000;
const MAX_BYTES = 1_000_000;

/** The tracker's page of one waybill, and the request that page sends. */
export const airFranceKlmPageUrl = (waybill: string): string => `${ORIGIN}/mycargo/shipment/detail/${waybill}`;
export const airFranceKlmApiUrl = (waybill: string): string => `${ORIGIN}/mycargo/api/tnt-api/shipments/${waybill}`;

const refusal = (status: number) => new ChallengeError(PROVIDER, `${NAME} refused the tracking request`, { status });

export class AirFranceKlmTracker {
  constructor(private readonly environment: AdapterEnvironment) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const waybill = airFranceKlmWaybill(raw);
    return runSteps({ carrier: PROVIDER, recorder: this.environment.recorder, signal: context.signal,
      budgetMs: context.budgetMs ?? BROWSER_TIMEOUT_MS + TRAWL_TRANSPORT_ALLOWANCE_MS }, [
      { id: 'trawl', run: ({ signal, remainingMs }) => this.browser(waybill, signal, remainingMs) },
    ]);
  }

  // Akamai resets the tracker's request from any client it has not seen move about the page, so the
  // browser service asks from the page and hands back only the reply for the whole waybill.
  private async browser(waybill: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    const trawl = this.environment.trawl;
    if (!trawl) throw new ChallengeError(PROVIDER, `${NAME} needs the browser tracking service`);
    const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1000, Math.floor(remainingMs / 10)));
    const timeoutMs = Math.floor(Math.min(BROWSER_TIMEOUT_MS, remainingMs - allowance));
    if (timeoutMs < 5000) throw new BudgetExceededError(PROVIDER, remainingMs);
    const url = airFranceKlmPageUrl(waybill), endpoint = airFranceKlmApiUrl(waybill);
    try {
      const page = await trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs, captureResponses: [endpoint], settleTimeout: timeoutMs },
        { provider: PROVIDER, timeoutMs, signal, fetcher: this.environment.fetcher, maxBytes: 4 * MAX_BYTES, requireSolved: false, captureWindow: 'last' });
      signal.throwIfAborted();
      if (page.url !== url) throw new SchemaError(PROVIDER, `${NAME} left its tracking page`);
      const replies = page.capturedResponses.filter((reply) => reply.url === endpoint), reply = replies[0];
      if (replies.length > 1 || (reply && reply.trackingNumberSubmitted !== waybill)) throw new SchemaError(PROVIDER, `${NAME} did not bind the whole tracking request`);
      if (!reply) {
        if ([401, 403, 428].includes(page.statusCode)) throw refusal(page.statusCode);
        if (page.statusCode === 429) throw new RateLimitedError(PROVIDER);
        if (page.statusCode >= 400) throw new UpstreamHttpError(PROVIDER, page.statusCode);
        throw new ChallengeError(PROVIDER, `${NAME}'s firewall did not accept the browser`, { reason: 'verification_unfinished' });
      }
      const retryAfter = retryAfterMs(Object.entries(reply.headers).find(([key]) => key.toLowerCase() === 'retry-after')?.[1]);
      // "No information available for this AWB", as the page reads both.
      if (reply.status === 412 || reply.status === 404) throw new NotFoundError(PROVIDER, `${NAME} has no information on this waybill`);
      if ([401, 403, 428].includes(reply.status)) throw refusal(reply.status);
      if (reply.status === 429) throw new RateLimitedError(PROVIDER, retryAfter);
      if (reply.status !== 200) throw new UpstreamHttpError(PROVIDER, reply.status, retryAfter);
      if (reply.error || reply.truncated || reply.base64Encoded || typeof reply.body !== 'string'
        || new TextEncoder().encode(reply.body).byteLength > MAX_BYTES) throw new TransportError(PROVIDER, `${NAME} returned incomplete tracking data`);
      let data: unknown;
      try { data = JSON.parse(reply.body); } catch { throw new SchemaError(PROVIDER, `${NAME} returned invalid tracking JSON`); }
      return parseAirFranceKlm(data, waybill);
    } catch (error) {
      // The outer browser-service request contains the waybill.
      if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
      if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AirFranceKlmTracker(environment);
  return { id: PROVIDER, steps: ['trawl'], recordsSteps: true, track: (input, context) => tracker.fetch(input.number, context),
    // The one step is the browser's, so only browser recognition can ask the airline.
    recognizeWithBrowser: (number, context) => accepted(() => airFranceKlmWaybill(number))
      ? recognizeFromBrowserLookup(() => tracker.fetch(number, context)) : Promise.resolve({ known: false, lastActivityAt: null }) };
};
