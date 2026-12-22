import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeTrunkrsNumber, normalizeTrunkrsPostcode, parseTrunkrs, PROVIDER, TRUNKRS_MAX_BYTES } from './parser.js';

/** The lookup behind parcel.trunkrs.nl, which takes the number and the postcode as HTTP Basic credentials. */
export const TRUNKRS_API = 'https://api.trunkrs.app/v2/tracing/details';
const REDIRECTS = [301, 302, 303, 307, 308];
// A missing page is a moved service, not a missing parcel: an unknown number gets a 401.
const GONE = [404, 410];
const HTML = /^\s*<(?:!doctype|html|head|body)\b/i;

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    if (HTML.test(body)) throw new ChallengeError(PROVIDER, 'Trunkrs answered with a web page instead of the shipment');
    throw new SchemaError(PROVIDER, 'Trunkrs returned a reply that is not JSON');
  }
}

export class TrunkrsTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, rawPostcode: string | null | undefined, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeTrunkrsNumber(raw);
    // Without the postcode the service opens nothing, so no request is made.
    const authorization = `Basic ${btoa(`${number}:${normalizeTrunkrsPostcode(rawPostcode)}`)}`;
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(TRUNKRS_API, { method: 'GET', signal, headers: {
        Accept: 'application/json', Authorization: authorization, 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: TRUNKRS_MAX_BYTES, redirect: 'manual',
        fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, ...GONE, 401] });
      if (REDIRECTS.includes(response.status) || GONE.includes(response.status)) {
        throw new TransportError(PROVIDER, 'Trunkrs tracking service is unavailable', { status: response.status });
      }
      const reply = json(decodeText(bytes));
      if (response.status === 401) {
        throw new IndeterminateError(PROVIDER, 'Trunkrs has no shipment for that number and postcode', { reason: 'portal_not_found' });
      }
      return parseTrunkrs(reply, number);
    };
    // A lookup that fails to reach Trunkrs, or hangs, gets one more try.
    return runSteps({ carrier: 'trunkrs', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TrunkrsTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  // Every lookup needs the postcode, and an unknown number and a wrong postcode
  // look alike, so the adapter cannot recognize a number alone.
  return {
    id: 'trunkrs', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, input.postcode, context),
  };
};
