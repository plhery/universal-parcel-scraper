/**
 * NewPackets' tracking page, newpackets.com, posts the numbers to its own `select.html`, which answers
 * `{code, msg, data}` with one entry per number: a summary status (`bean`) and the rows (`detail`).
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { trustingExpiredCertificate } from '../../core/transport/expiredCertificate.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, NEWPACKETS_MAX_BYTES, normalizeNewpacketsNumber, parseNewpackets, PROVIDER } from './parser.js';

export { normalizeNewpacketsNumber, parseNewpackets } from './parser.js';

export const NEWPACKETS_PAGE = 'https://newpackets.com/';
export const NEWPACKETS_LOOKUP = 'https://newpackets.com/select.html';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|webblock|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const ALLOWED = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 500, 502, 503];
const DEFAULT_BUDGET_MS = 15_000;

/**
 * The certificate newpackets.com still sends past its expiry, DigiCert's Encryption Everywhere certificate for the
 * host, by its SHA-256 fingerprint. A renewed certificate verifies as usual and needs no change here.
 */
const SERVED_CERTIFICATE = { host: 'newpackets.com',
  fingerprint256: 'B2:E8:01:1E:26:95:0D:AB:AF:97:3F:E0:0B:3D:6E:17:89:2D:8B:76:24:84:2B:A2:65:F5:EA:F4:7F:19:F6:2E' };
const trustingServed = trustingExpiredCertificate(SERVED_CERTIFICATE);

/** The reply's JSON; a page in its place is a check or a moved route. */
export function newpacketsPayload(status: number, body: string): unknown {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
  if (status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status });
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not JSON`, { cause: error });
  }
}

export class NewpacketsTracker {
  readonly #fetcher: typeof fetch;

  /** The lookup is read trusting the certificate the site still serves past its expiry, over the global fetch or a host's own fetcher. */
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.#fetcher = trustingServed(options.fetcher);
  }

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(NEWPACKETS_LOOKUP, {
      method: 'POST', signal, body: new URLSearchParams({ ids: number }).toString(), headers: {
        Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest', Origin: 'https://newpackets.com', Referer: `${NEWPACKETS_PAGE}?nums=${number}`,
        'User-Agent': userAgentOf(this.options.userAgent),
      },
    }, { provider: CARRIER, fetcher: this.#fetcher, maxBytes: NEWPACKETS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: ALLOWED });
    return parseNewpackets(newpacketsPayload(response.status, decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '').trim()), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeNewpacketsNumber(raw);
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new NewpacketsTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeNewpacketsNumber(number))),
  };
};
