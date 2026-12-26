import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CTTYEX, CTTYEX_MAX_BYTES, normalizeCttyexNumber, parseTrackingByNos, type TrackingByNosCarrier } from './parser.js';
import { withoutScript } from './script.js';

/** The lookup the tracking page on www.cttyvip888.com makes for the numbers in its form. */
export const CTTYEX_API = 'https://www.cttyvip888.com/index/tracknumber/getTrackingByNos';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or Alibaba Cloud's firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|<title>\s*(?:滑动验证|验证码|访问被拒绝)/i;

/** A carrier whose tracker is this system, on CTTYEX's host or another forwarder's. */
export interface TrackingByNosTenant extends TrackingByNosCarrier {
  /** The catalog id the steps are recorded under. */
  readonly carrier: string;
  /** The lookup its tracking page makes, `https://<host>/index/tracknumber/getTrackingByNos`. */
  readonly api: string;
  /** The array can come encoded once more, as a JSON string, as some trackers of the system send a known number's. */
  readonly encodedTwice?: true;
}

function json(body: string, tenant: TrackingByNosTenant): unknown {
  const { provider } = tenant;
  let payload: unknown;
  try {
    payload = JSON.parse(body);
    return tenant.encodedTwice && typeof payload === 'string' ? JSON.parse(payload) : payload;
  } catch (cause) {
    if (typeof payload !== 'string' && CHALLENGE.test(body.slice(0, 64_000))) {
      throw new ChallengeError(provider, `${provider} answered with a browser check`, { cause });
    }
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`, { cause });
  }
}

/** One carrier's tracker on this system: one lookup, sent once more after a network failure or a timeout. */
export class TrackingByNosTracker {
  constructor(private readonly tenant: TrackingByNosTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const { tenant } = this;
    const { provider } = tenant;
    const number = tenant.normalize(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(`${tenant.api}?nos=${number}`, { method: 'GET', signal, headers: {
        // The page's language. The tracker fails with HTTP 500 on the `*` Node's fetch sends by default.
        Accept: 'application/json', 'Accept-Language': 'zh-CN', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: CTTYEX_MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410] });
      // The lookup answers every number with HTTP 200; a redirect or a 404 is a moved route.
      if (response.status !== 200) throw new TransportError(provider, `${provider} tracking lookup moved`);
      return withoutScript(parseTrackingByNos(json(decodeText(bytes), tenant), number, tenant), provider);
    };
    // A read that fails to reach the site, or hangs, gets one more: the first gets half of the budget.
    return runSteps({ carrier: tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

const CTTYEX_TENANT: TrackingByNosTenant = { ...CTTYEX, carrier: 'cttyex', api: CTTYEX_API };

export class CttyexTracker extends TrackingByNosTracker {
  constructor(options: ConstructorParameters<typeof TrackingByNosTracker>[1] = {}) { super(CTTYEX_TENANT, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CttyexTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'cttyex', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeCttyexNumber(number))),
  };
};
