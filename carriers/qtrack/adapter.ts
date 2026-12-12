import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeQtrackNumber, parseQtrack, PROVIDER, QTRACK_MAX_BYTES } from './parser.js';

/** The tracking API QTrack's page asks, with the number in its path and an empty POST. */
export const QTRACK_DETAILS = 'https://api.qtrack.io/api/tracking/details/';
const PAGE = 'https://qtrack.io';
const MOVED = [301, 302, 303, 307, 308, 404];
const DEFAULT_BUDGET_MS = 20_000;

/** The details request of one number, as the page makes it. */
export function qtrackDetailsUrl(number: string): string {
  return `${QTRACK_DETAILS}${encodeURIComponent(number)}`;
}

export class QtrackTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(qtrackDetailsUrl(number), { method: 'POST', signal, headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', Origin: PAGE, Referer: `${PAGE}/`,
      'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: QTRACK_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...MOVED, 400] });
    // A number QTrack does not hold is its HTTP 400 with an error type; a redirect or a 404 is a moved route.
    if (response.status !== 200 && response.status !== 400) throw new TransportError(PROVIDER, 'QTrack tracking API moved', { status: response.status });
    return parseQtrack(decodeText(bytes), number, response.status);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeQtrackNumber(raw);
    // A read that fails to reach the API, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new QtrackTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
