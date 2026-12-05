import { recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { JET_CARGO_MAX_BYTES, normalizeJetCargoNumber, parseJetCargo, PROVIDER } from './parser.js';

export { jetCargoClock, normalizeJetCargoNumber, parseJetCargo } from './parser.js';

/** The service the tracker at jetcargoservice.com asks, with the order number as the last path segment. */
export const JET_CARGO_LOOKUP = 'https://appjcs.com/rest/index.php/ordenes/obtener_orden/';
/** The tracker's page for one order. */
export const JET_CARGO_SITE = 'https://www.jetcargoservice.com/';
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 20_000;
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required)|captcha|Not Acceptable|Request Rejected/i;

export const jetCargoLookupUrl = (number: string): string => `${JET_CARGO_LOOKUP}${encodeURIComponent(number)}`;

export class JetCargoTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(jetCargoLookupUrl(number), { signal, headers: {
      Accept: 'application/json, text/plain, */*', Origin: 'https://www.jetcargoservice.com', Referer: JET_CARGO_SITE,
      'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: JET_CARGO_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 403, 406] });
    const body = decodeText(bytes);
    // The site's firewall refuses some clients with 406; a refusal or redirect is never a missing order.
    if ([403, 406].includes(response.status)) throw new ChallengeError(PROVIDER, 'Jet Cargo Service refused the request', { status: response.status });
    if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, 'Jet Cargo Service moved its tracking service', { status: response.status });
    if (response.status !== 200) throw new IndeterminateError(PROVIDER, 'Jet Cargo Service did not answer with its tracking reply');
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch (cause) {
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Jet Cargo Service answered with a browser check', { cause });
      throw new SchemaError(PROVIDER, 'Jet Cargo Service returned a reply that is not JSON', { cause });
    }
    return parseJetCargo(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeJetCargoNumber(raw);
    // A read that fails to reach the service, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: 'jet-cargo-service', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new JetCargoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'jet-cargo-service', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context)),
  };
};
