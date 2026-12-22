import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { gulfWaybill, parseGulfAir, PROVIDER } from './parser.js';

/** The history page, as Gulf Air's site opens it: with its site name CHAMP asks no reCAPTCHA. */
export const gulfPageUrl = (waybill: string): string =>
  `https://ebooking.champ.aero/trace/trace.asp?Carrier=GF&Shipment_text=${waybill}&Header=no&Site=GulfAir`;

export const adapter: AdapterFactory = (environment) => {
  const read = async (waybill: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
    const { response, bytes } = await fetchBounded(gulfPageUrl(waybill), {
      signal, headers: { Accept: 'text/html', 'User-Agent': userAgentOf(environment.userAgent) },
    }, { provider: PROVIDER, fetcher: environment.fetcher, timeoutMs, maxBytes: 1024 * 1024, allowHttpStatuses: [403] });
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'Gulf Air Cargo refused the request');
    return parseGulfAir(decodeText(bytes, 'windows-1252'), waybill);
  };
  const track = async (raw: string, context: TrackingContext = {}): Promise<CarrierResult> => {
    context.signal?.throwIfAborted();
    const waybill = gulfWaybill(raw);
    return runSteps({ carrier: PROVIDER, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 20_000 }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(waybill, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(waybill, signal, remainingMs)),
    ]);
  };
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => track(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => track(number, context), () => accepted(() => gulfWaybill(number))),
  };
};
