import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, MaintenanceError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { BOVO_MAX_BYTES, CARRIER, isBovoBlocked, normalizeBovoNumber, parseBovo, PROVIDER } from './parser.js';

export { normalizeBovoNumber, parseBovo } from './parser.js';

/** The tracking page, which looks up the number in its address. */
export const BOVO_PAGE = 'https://panel.bovo.com.tr/kargo-takip';
const REDIRECTS = [301, 302, 303, 307, 308];
// The page answers an unknown number with a notice: a missing route is not a missing shipment.
const GONE = [404, 410];
const DEFAULT_BUDGET_MS = 15_000;

/** The tracking page's address for a number, as its form builds it. */
export function bovoLookupUrl(number: string): string {
  return `${BOVO_PAGE}?${new URLSearchParams({ tracking_number: number })}`;
}

export class BovoTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(bovoLookupUrl(number), { method: 'GET', signal, headers: {
      Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: BOVO_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, ...GONE, 403, 503] });
    const { status } = response;
    const body = decodeText(bytes);
    if (status === 403 || status === 503) {
      if (response.headers.get('cf-mitigated') === 'challenge' || isBovoBlocked(body)) {
        throw new ChallengeError(PROVIDER, 'Bovo answered with a browser check', { status });
      }
      if (status === 403) throw new ChallengeError(PROVIDER, 'Bovo refused the lookup', { status });
      throw new MaintenanceError(PROVIDER, undefined, { status });
    }
    // A redirect or a missing route is a moved tracker. Rate limits and server errors raise their own kinds.
    if (status !== 200) throw new TransportError(PROVIDER, 'Bovo tracking page is unavailable', { status });
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType && !/^text\/html\b/i.test(contentType)) {
      throw new SchemaError(PROVIDER, 'Bovo answered with something other than its tracking page');
    }
    return parseBovo(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeBovoNumber(raw);
    // A read that fails to reach the site, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

// No recognition: Bovo's ten-digit numbers run densely and no detection rule offers Bovo,
// so preflight never asks it.
export const adapter: AdapterFactory = (environment) => {
  const tracker = new BovoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
