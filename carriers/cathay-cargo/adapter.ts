import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { cathayWaybill, parseCathay, PROVIDER } from './parser.js';

const VERIFICATION = /<title>\s*(?:Access Denied|Just a moment|Attention Required|Request Rejected)|cf-chl|_Incapsula_Resource/i;

export const cathayPageUrl = (waybill: string): string =>
  `https://www.cathaycargoterminal.com/en-us/Shipment-Tracking/AWBPrefix/${waybill.slice(0, 3)}/AWBSuffix/${waybill.slice(4)}`;

export const adapter: AdapterFactory = (environment) => {
  const read = async (waybill: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
    const { response, bytes } = await fetchBounded(cathayPageUrl(waybill), {
      signal, headers: { Accept: 'text/html', 'User-Agent': userAgentOf(environment.userAgent) },
    }, { provider: PROVIDER, fetcher: environment.fetcher, timeoutMs, maxBytes: 1024 * 1024, allowHttpStatuses: [403] });
    const html = decodeText(bytes, 'utf-8');
    if (response.status === 403 || VERIFICATION.test(html)) throw new ChallengeError(PROVIDER, 'Cathay Cargo refused the request');
    return parseCathay(html, waybill);
  };
  const track = async (raw: string, context: TrackingContext = {}): Promise<CarrierResult> => {
    context.signal?.throwIfAborted();
    const waybill = cathayWaybill(raw);
    return runSteps({ carrier: PROVIDER, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 20_000 }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(waybill, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(waybill, signal, remainingMs)),
    ]);
  };
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => track(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => track(number, context), () => accepted(() => cathayWaybill(number))),
  };
};
