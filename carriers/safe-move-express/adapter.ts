import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeSafeMoveNumber, parseSafeMove, PROVIDER, SAFE_MOVE_MAX_BYTES } from './parser.js';

/** The lookup the tracking page on smxcc.com makes. */
export const SAFE_MOVE_API = 'https://api.smxcc.com/SMECService.svc/TrackDetails';
/** The guest account the page's script sends for every visitor. */
const GUEST = { AccountNo: 'WEBONLINE', AccountPWD: 'IT@SMEC' }; // gitleaks:allow
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;

export class SafeMoveTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(SAFE_MOVE_API, { method: 'POST', signal, headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
    }, body: JSON.stringify({ ...GUEST, TrackingNos: [{ AwbNo: number }] }) }, { provider: PROVIDER,
      timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: SAFE_MOVE_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher,
      allowHttpStatuses: [...REDIRECTS, 403, 404, 410] });
    const { status } = response;
    const body = decodeText(bytes);
    if (status === 403 || CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Safe Move Express answered with a browser check', { status });
    // An unknown waybill comes back as an empty entry with a 200: a missing route is not a missing parcel.
    if (status !== 200) throw new TransportError(PROVIDER, 'Safe Move Express moved its tracking lookup', { status });
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch (cause) {
      throw new SchemaError(PROVIDER, 'Safe Move Express returned a reply that is not JSON', { cause });
    }
    return parseSafeMove(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeSafeMoveNumber(raw);
    // A lookup that fails to reach the service, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'safe-move-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SafeMoveTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'safe-move-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSafeMoveNumber(number))),
  };
};
