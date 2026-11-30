import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import {
  BRUNEI_POST_API, BRUNEI_POST_MAX_BYTES, BRUNEI_POST_PAGE, normalizeBruneiPostNumber, parseBruneiPostItem, PROVIDER, readBruneiPostToken,
} from './parser.js';

// The login the tracking page's script sends for every visitor; it issues a token that lasts the day.
const VISITOR_LOGIN = { Login: 'bn@postglobal', Password: 'nZgSHRGiywe9ljd', RequestIP: '0.0.0.0' }; // gitleaks:allow
const DEFAULT_BUDGET_MS = 15_000;

/** The same failure without the request details fetchBounded attaches: they hold the login or the token. */
function withoutLogin(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(error.provider, error.cause);
  return error;
}

const json = (bytes: Uint8Array, status: number): unknown => {
  const text = decodeText(bytes);
  if (/^\s*</.test(text)) {
    if (/captcha|cf-chl|challenge-platform|Just a moment|Access denied/i.test(text)) throw new ChallengeError(PROVIDER, 'Brunei Post answered with a browser check', { status });
    throw new TransportError(PROVIDER, 'Brunei Post answered with a page instead of data', { status });
  }
  return parseJsonBytes(bytes, PROVIDER);
};

export const adapter: AdapterFactory = environment => {
  const lookup = async (raw: string, context: TrackingContext = {}) => {
    const number = normalizeBruneiPostNumber(raw);
    return runSteps({ carrier: PROVIDER, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS }, [{
      id: 'direct',
      async run({ signal, remainingMs }) {
        const deadline = performance.now() + remainingMs;
        const left = () => Math.max(1, Math.floor(deadline - performance.now()));
        const headers = { 'User-Agent': userAgentOf(environment.userAgent), Accept: 'application/json', Origin: 'https://bn.postglobal.online', Referer: BRUNEI_POST_PAGE };
        const options = () => ({ provider: PROVIDER, timeoutMs: left(), maxBytes: BRUNEI_POST_MAX_BYTES, fetcher: environment.fetcher, allowHttpStatuses: [401] });
        try {
          const login = await fetchBounded(`${BRUNEI_POST_API}/token/create`, {
            method: 'POST', signal, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(VISITOR_LOGIN),
          }, options());
          const token = readBruneiPostToken(json(login.bytes, login.response.status));
          signal.throwIfAborted();
          const item = await fetchBounded(`${BRUNEI_POST_API}/item/getItemStatus?ItemCode=${encodeURIComponent(number)}`, {
            signal, headers: { ...headers, token },
          }, options());
          return parseBruneiPostItem(json(item.bytes, item.response.status), number);
        } catch (error) {
          throw withoutLogin(error);
        }
      },
    }]);
  };
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct'],
    track: (input, context) => lookup(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => lookup(number, context), () => accepted(() => normalizeBruneiPostNumber(number))),
  };
};
