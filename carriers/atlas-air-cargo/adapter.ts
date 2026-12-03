import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ATLAS_MAX_BYTES, normalizeAtlasWaybill, parseAtlasReply, PROVIDER } from './parser.js';

export { ATLAS_PREFIXES, normalizeAtlasWaybill, parseAtlasReply } from './parser.js';

/** Atlas Air's tracker, which Polar Air Cargo's tracking page embeds, over HTTPS. */
export const PAGE = 'https://jumpseat.atlasair.com/aa/tracktracehtml/TrackTrace.html';
export const LOOKUP = 'https://jumpseat.atlasair.com/tracktraceapi/api/FreightContProvdr/GetFrieghtDtlByAwbNo';
/** The lookup the page's script asks, with the waybill's prefix and serial apart. */
export const atlasLookupUrl = (prefix: string, serial: string): string => `${LOOKUP}?prfx=${prefix}&serial=${serial}`;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The waybill as the page asks for it, from the page that opens it. */
  private async read(prefix: string, serial: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(atlasLookupUrl(prefix, serial), {
      signal,
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01', Referer: `${PAGE}?pe=${prefix}&se=${serial}`,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: ATLAS_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The service answers every waybill, an unknown one with an empty record; it fails only on a request without a
    // serial, which the adapter never sends. A redirect, a refusal, an error or a missing route is an unavailable service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseAtlasReply(decodeText(bytes, 'utf-8'), `${prefix}${serial}`);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const { prefix, serial } = normalizeAtlasWaybill(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'atlas-air-cargo', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(prefix, serial, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(prefix, serial, signal, remainingMs)),
    ]);
  }
}

/** One adapter for Atlas Air and Polar Air Cargo, whose waybills the same tracker answers by their own prefixes. */
export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'atlas-air-cargo', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAtlasWaybill(number))),
  };
};
