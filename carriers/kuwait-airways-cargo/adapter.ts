import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { trustingIntermediates } from '../../core/transport/intermediates.js';
import { DIGICERT_GLOBAL_G2_CA1 } from '../diakinisis/certificate.js';
import { kuwaitSerial, parseKuwait, PROVIDER } from './parser.js';

const LOOKUP = 'https://services.kuwaitairways.com/cargo/api/GetCargoInfo/229/';
const PAGE = 'https://www.kuwaitairways.com/en/cargo/tracking';
const VERIFICATION = /<title>\s*(?:Access Denied|Just a moment|Attention Required|Request Rejected)|cf-chl|_Incapsula_Resource/i;
// The server leaves out its certificate's intermediate.
const trusting = trustingIntermediates([DIGICERT_GLOBAL_G2_CA1]);

export const adapter: AdapterFactory = (environment) => {
  const fetcher = trusting(environment.fetcher);
  const read = async (serial: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
    const { response, bytes } = await fetchBounded(`${LOOKUP}${serial}/en`, {
      signal, headers: { Accept: 'application/json', Referer: PAGE, 'User-Agent': userAgentOf(environment.userAgent) },
    }, { provider: PROVIDER, fetcher, timeoutMs, maxBytes: 1024 * 1024, allowHttpStatuses: [403] });
    const body = decodeText(bytes, 'utf-8');
    if (response.status === 403 || VERIFICATION.test(body)) throw new ChallengeError(PROVIDER, 'Kuwait Airways Cargo refused the request');
    return parseKuwait(body, serial);
  };
  const track = async (raw: string, context: TrackingContext = {}): Promise<CarrierResult> => {
    context.signal?.throwIfAborted();
    const serial = kuwaitSerial(raw);
    return runSteps({ carrier: PROVIDER, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 20_000 }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(serial, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(serial, signal, remainingMs)),
    ]);
  };
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => track(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => track(number, context), () => accepted(() => kuwaitSerial(number))),
  };
};
