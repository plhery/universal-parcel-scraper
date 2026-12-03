import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ENVIOPACK_AR, ENVIOPACK_MAX_BYTES, enviopackRefusal, normalizeEnviopackNumber, parseEnviopackReply, type EnviopackSite } from './parser.js';

type TrackerOptions = { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string };

/** One of Envíopack's national trackers, over HTTPS. Its Mexican tracker reads its own API the same way. */
export class EnviopackTracker {
  constructor(private readonly site: EnviopackSite, private readonly options: TrackerOptions = {}) {}

  /** The number asked for in the address, as the tracking page asks. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { provider, page, lookup } = this.site;
    const { response, bytes } = await fetchBounded(`${lookup}${encodeURIComponent(number)}`, {
      signal,
      headers: { Accept: 'application/json, */*', Origin: page, Referer: `${page}/`, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider, fetcher: this.options.fetcher, maxBytes: ENVIOPACK_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(provider);
    // A number the API does not hold is a 404 with its own message; a redirect, a refusal or a missing route is not.
    if (response.status !== 200) throw enviopackRefusal(response.status, decodeText(bytes, 'utf-8'), this.site);
    return parseEnviopackReply(decodeText(bytes, 'utf-8'), number, this.site);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeEnviopackNumber(raw, this.site);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: this.site.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** An adapter for one of Envíopack's national trackers. */
export function enviopackAdapter(site: EnviopackSite): AdapterFactory {
  return (environment) => {
    const tracker = new EnviopackTracker(site, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: site.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeEnviopackNumber(number, site))),
    };
  };
}

export const adapter: AdapterFactory = enviopackAdapter(ENVIOPACK_AR);
