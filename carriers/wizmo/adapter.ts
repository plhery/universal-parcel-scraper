import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, MaintenanceError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, isNetworkFailure, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isWizmoBlocked, normalizeWizmoNumber, parseWizmo, PROVIDER, WIZMO_MAX_BYTES, WIZMO_NOT_FOUND, wizmoJson } from './parser.js';

/** Wizmo's tracking page and the lookup its script asks, over HTTPS. */
export const PAGE = 'https://shipwizmo.com/tracking';
export const LOOKUP = 'https://shipwizmo.com/api/track-shipment';

const REDIRECTS = [301, 302, 303, 307, 308];
const JSON_TYPE = /^application\/(?:problem\+)?json\b/i;
// The tracker takes ten to twenty seconds to answer a number it does not hold.
const DEFAULT_BUDGET_MS = 45_000;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The request the tracking page's script makes: the number alone, without a session, token or CAPTCHA. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const url = `${LOOKUP}?tracking_code=${encodeURIComponent(number)}`;
    const { response, bytes } = await fetchBounded(url, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Referer: `${PAGE}/${encodeURIComponent(number)}`,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: WIZMO_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 400, 401, 403, 404, 410, 429, 500, 502, 503, 504] });
    const { status } = response;
    const body = decodeText(bytes, 'utf-8');
    const json = JSON_TYPE.test(response.headers.get('content-type') ?? '') || body.trimStart().startsWith('{');
    if (status === 429) throw new RateLimitedError(PROVIDER);
    if ((status === 401 || status === 403 || status === 503) && isWizmoBlocked(body)) {
      throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status });
    }
    if (status === 503) throw new MaintenanceError(PROVIDER, undefined, { status });
    if (status === 404 && json) {
      // Only the tracker's own answer is a number it does not hold; a 404 without it is a route it no longer has.
      const payload = wizmoJson(body);
      if (isRecord(payload) && payload.error === WIZMO_NOT_FOUND) return parseWizmo(payload, number);
    }
    // The tracker answers a failure behind it with HTTP 502 now and then: an unavailable tracker, never a missing parcel.
    if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking is unavailable`, { status });
    if (!json) {
      if (isWizmoBlocked(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status });
      // The site answers a path it does not route with its tracking app's page.
      throw new SchemaError(PROVIDER, `${PROVIDER} answered with a page instead of its tracking reply`);
    }
    return parseWizmo(wizmoJson(body), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeWizmoNumber(raw);
    // A lookup that fails to reach the tracker, hangs or meets its intermittent HTTP 502 gets one more try: the
    // first gets half of the budget.
    return runSteps({ carrier: 'wizmo', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      { ...networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
        recovers: (error) => isNetworkFailure(error) || (error instanceof TransportError && error.status === 502) },
    ]);
  }
}

// No recognition: the tracker takes longer than recognition's budget to answer a number it does not hold,
// so a check would end inconclusive.
export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'wizmo', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
