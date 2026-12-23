import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { PageRest } from '../../core/runner/pageRest.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { trawlPageStep } from '../../core/transport/trawlPage.js';
import { challengeWhenBlocked, type TrawlClient } from '../../core/transport/trawl.js';
import { GLOBALPOST_MAX_BYTES, normalizeGlobalpostNumber, parseGlobalpost, PROVIDER, readGlobalpostRedirect } from './parser.js';

/** The page the tracking form on goglobalpost.com opens for the number typed in, which it reads after `#`. */
export const GLOBALPOST_TRACK_DETAIL = 'https://www.goglobalpost.com/track-detail/';

/** The tracking page for one number, as the site's tracking form opens it. */
export const globalpostTrackingUrl = (number: string) => `${GLOBALPOST_TRACK_DETAIL}#t=${normalizeGlobalpostNumber(number)}`;

/** What the page shows once GlobalPost's API has answered. */
export const GLOBALPOST_READY = '.single-tracking-container, .trackingErrorSectionShow';

export class GlobalpostTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; trawl?: TrawlClient | null } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeGlobalpostNumber(raw);
    // The page asks GlobalPost's API for the shipment from the browser, and Cloudflare checks every
    // request without one, so only the browser step reads it.
    const page = trawlPageStep({ ...this.options, provider: PROVIDER, url: globalpostTrackingUrl(number), maxBytes: GLOBALPOST_MAX_BYTES,
      // The card once the API answers, or the search page's notice it sends an unknown number to.
      contentWaitForSelector: GLOBALPOST_READY,
      parseRedirect: (redirected, html) => readGlobalpostRedirect(redirected, number, html), parse: html => parseGlobalpost(html, number) });
    const rest = new PageRest('globalpost', this.options.trawl);
    return runSteps({ carrier: 'globalpost', budgetMs: context.budgetMs ?? 60_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ ...page, enabled: true, run: (step) => {
      if (!this.options.trawl) throw new ChallengeError(PROVIDER, 'GlobalPost requires the browser tracking service');
      return rest.read(PROVIDER, () => page.run(step)
        .catch(challengeWhenBlocked(PROVIDER, 'GlobalPost refused the browser service at its Cloudflare check')));
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new GlobalpostTracker({ fetcher: environment.fetcher, recorder: environment.recorder, trawl: environment.trawl });
  return {
    id: 'globalpost', recordsSteps: true, steps: ['trawl'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
