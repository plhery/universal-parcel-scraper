import { type AdapterFactory, recognizeFromLookup, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { JETSPEED_MAX_BYTES, JETSPEED_NUMBER, JETSPEED_SITE, type JetspeedSite, jetspeedUrl, parseJetspeedPage } from './parser.js';

const REDIRECTS = [301, 302, 303, 307, 308];
// The site fails with HTTP 500 on `Accept-Language: *`, which Node's fetch sends by default.
const LANGUAGES = 'zh-CN,zh;q=0.9,en;q=0.8';

export class JetspeedTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; site?: JetspeedSite } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const site = this.options.site ?? JETSPEED_SITE;
    const { provider, name } = site;
    const number = raw.replace(/\s+/g, '').toUpperCase();
    if (!JETSPEED_NUMBER.test(number)) throw new InvalidInputError(provider, `Enter one ${name} tracking number`);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(jetspeedUrl(number, site), { signal, headers: {
        Accept: 'text/html', 'Accept-Language': LANGUAGES, 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: JETSPEED_MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 403] })
        .catch((error: unknown) => { signal.throwIfAborted(); throw error; });
      signal.throwIfAborted();
      if (REDIRECTS.includes(response.status)) throw new TransportError(provider, `${name} redirected its tracker`, { status: response.status });
      if (response.status === 403) throw new ChallengeError(provider, `${name} refused the lookup`, { status: 403 });
      return parseJetspeedPage(decodeText(bytes), number, site);
    };
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: provider, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** The adapter of a site that runs JETSPEED's tracker. */
export const siteAdapter = (site: JetspeedSite): AdapterFactory => (environment) => {
  const tracker = new JetspeedTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent, site });
  return {
    // The rows follow a plan on the tracker's clock: one dated after the lookup waits until it is due.
    id: site.provider, recordsSteps: true, plannedScans: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    // The tracker's error page names an unknown number, so recognition asks the same lookup.
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context)),
  };
};

export const adapter: AdapterFactory = siteAdapter(JETSPEED_SITE);
