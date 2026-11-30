import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { HERCULES_MAX_BYTES, herculesNumber, parseHercules, PROVIDER } from './parser.js';

/** Hercules' Track Shipment page, whose form posts to itself. */
export const HERCULES_PAGE = 'https://herculesfreight.com/Forms/TrackShipment';
const ORIGIN = 'https://herculesfreight.com';
// The form is multipart. The body is written out, so any fetcher sends it as it is.
const BOUNDARY = '----HerculesTrackShipmentForm7d1c4e';
const SESSION = /^ci_session=[^\s;,]{1,512}/;
const BLOCKED = /Sucuri WebSite Firewall|sucuri_cloudproxy_js|Access from your Country was disabled|<title>\s*(?:Just a moment|Access Denied)/i;

/** The form's fields for one PRO, as the page's form sends them. */
export function herculesForm(number: string): string {
  const fields: [string, string][] = [['TrackerType', 'Pro Number'], ['TrackerValue', number], ['btn_submit', 'Submit']];
  return `${fields.map(([name, value]) => `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`).join('')}--${BOUNDARY}--\r\n`;
}

/** The same failure without the request and response details fetchBounded attaches: they hold the session cookie. */
function withoutSession(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(error.provider, error.cause);
  return error;
}

export class HerculesTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = herculesNumber(raw);
    const userAgent = userAgentOf(this.options.userAgent);
    const accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const left = () => Math.max(1, Math.floor(deadline - performance.now()));
      try {
        // The page opens the session the form posts in.
        const page = await fetchBounded(HERCULES_PAGE, { method: 'GET', signal, headers: { Accept: accept, 'User-Agent': userAgent } },
          { provider: PROVIDER, timeoutMs: left(), fetcher: this.options.fetcher, maxBytes: HERCULES_MAX_BYTES });
        const opened = decodeText(page.bytes);
        if (!opened.includes('TrackerValue') && BLOCKED.test(opened.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Hercules answered with a block page');
        const cookie = page.response.headers.getSetCookie().map((header) => SESSION.exec(header)?.[0]).filter(Boolean).join('; ');
        signal.throwIfAborted();
        const { bytes } = await fetchBounded(HERCULES_PAGE, { method: 'POST', signal, body: herculesForm(number), headers: {
          Accept: accept, 'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`, Origin: ORIGIN, Referer: HERCULES_PAGE,
          'User-Agent': userAgent, ...(cookie ? { Cookie: cookie } : {}),
        } }, { provider: PROVIDER, timeoutMs: left(), fetcher: this.options.fetcher, maxBytes: HERCULES_MAX_BYTES });
        return parseHercules(decodeText(bytes), number);
      } catch (error) {
        throw withoutSession(error);
      }
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HerculesTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => herculesNumber(number))),
  };
};
