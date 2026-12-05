import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeYesSpeedNumber, parseYesSpeed, PROVIDER, YES_SPEED_MAX_BYTES } from './parser.js';

export { normalizeYesSpeedNumber, parseYesSpeed } from './parser.js';

/** The tracker the home page's 出货跟踪 box opens, with its numbers in `trackNumber`. */
export const YES_SPEED_TRACKER = 'https://www.yes-speed.com:84/track';
/** The lookup the tracker's script asks, with the numbers in `codes`. */
export const YES_SPEED_API = 'https://www.yes-speed.com:84/prod-api/tmsbusiness/trackEvent/oms/hawbcode/v2';
const REDIRECTS = [301, 302, 303, 307, 308];

/** The lookup's address for one number. */
export const yesSpeedUrl = (number: string): string => `${YES_SPEED_API}?codes=${encodeURIComponent(number)}`;

export class YesSpeedTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYesSpeedNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(yesSpeedUrl(number), { signal, headers: {
        Accept: 'application/json, text/plain, */*', Referer: `${YES_SPEED_TRACKER}?trackNumber=${encodeURIComponent(number)}`,
        'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: YES_SPEED_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 405, 410] });
      const body = decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '');
      // The lookup answers JSON for every number; a page in its place is a firewall's or a proxy's.
      if (response.status === 403 || /^\s*</.test(body)) throw new ChallengeError(PROVIDER, 'Yes-speed answered with a page instead of its lookup');
      // An unknown number is HTTP 200 too; anything else is a moved route.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'Yes-speed tracking lookup is unavailable', { status: response.status });
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch (cause) {
        throw new SchemaError(PROVIDER, 'Yes-speed returned a reply that is not JSON', { cause });
      }
      return parseYesSpeed(payload, number);
    };
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of the budget, so the
    // retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YesSpeedTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYesSpeedNumber(number))),
  };
};
