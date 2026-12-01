import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { trustingExpiredCertificate } from '../../core/transport/expiredCertificate.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, LTEXP_MAX_BYTES, LTEXP_ORIGIN, ltexpJson, ltexpLookupUrl, normalizeLtexpNumber, parseLtexp, PROVIDER } from './parser.js';

export { parseLtexp } from './parser.js';
const REDIRECTS = [301, 302, 303, 307, 308];

/**
 * The certificate www.ltexp.com.cn still sends past its expiry, RapidSSL's for the host, by its SHA-256
 * fingerprint. A renewed certificate verifies as usual and needs no change here.
 */
const SERVED_CERTIFICATE = { host: 'www.ltexp.com.cn',
  fingerprint256: '9B:F3:1E:BA:AC:3D:BA:A2:72:5C:BD:FA:77:1F:75:FF:3B:B4:76:56:0B:62:00:68:8A:F2:64:F8:DB:E3:1C:D1' };
const trustingServed = trustingExpiredCertificate(SERVED_CERTIFICATE);

export class LtexpTracker {
  readonly #fetcher: typeof fetch;

  /** The tracker is read trusting the certificate it still serves past its expiry, over the global fetch or a host's own fetcher. */
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.#fetcher = trustingServed(options.fetcher);
  }

  fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeLtexpNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      // The home page's tracking box: a GET with the waybill, and no session, token or captcha.
      const { response, bytes } = await fetchBounded(ltexpLookupUrl(number), { signal, headers: {
        Accept: 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest',
        Referer: `${LTEXP_ORIGIN}/`, 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, fetcher: this.#fetcher, maxBytes: LTEXP_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 401, 403, 404, 410] });
      if ([401, 403].includes(response.status)) {
        throw new ChallengeError(PROVIDER, 'Letian refused its guest request', { status: response.status, reason: 'api_denied' });
      }
      // An unknown waybill is HTTP 200 too; anything else is a moved route.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'Letian tracking endpoint moved', { status: response.status });
      return parseLtexp(ltexpJson(decodeText(bytes)), number);
    };
    // A request that fails to reach the server, or hangs, gets one more try in the rest of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new LtexpTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
