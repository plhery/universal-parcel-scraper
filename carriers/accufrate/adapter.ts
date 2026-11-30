import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  ACCUFRATE_MAX_BYTES, ACCUFRATE_ORIGIN, ACCUFRATE_TRACK_PATH, accufrateTrackUrl, normalizeAccufrateNumber, parseAccufratePage, PROVIDER,
} from './parser.js';

const DEFAULT_BUDGET_MS = 15_000;
const REDIRECTS = [301, 302, 303, 307, 308];
// The tracker answers with a page; a missing page is a moved route, not a missing shipment.
const MOVED = [404, 410];

/**
 * The tokened address the tracker redirects to, on its own host and for the same number;
 * anything else is a moved route.
 */
function tokenedAddress(location: string | null, number: string): string {
  let target: URL | undefined;
  try {
    target = location ? new URL(location, ACCUFRATE_ORIGIN) : undefined;
  } catch {
    target = undefined;
  }
  if (!target || target.origin !== ACCUFRATE_ORIGIN || target.pathname.toLowerCase() !== ACCUFRATE_TRACK_PATH.toLowerCase()
    || target.searchParams.get('trackNo') !== number || !/^\d{1,24}$/.test(target.searchParams.get('token') ?? '')) {
    throw new TransportError(PROVIDER, 'accuFRATE redirected its tracking page elsewhere');
  }
  return target.href;
}

export const adapter: AdapterFactory = (environment) => {
  const lookup = async (raw: string, context: TrackingContext = {}) => {
    const number = normalizeAccufrateNumber(raw);
    return runSteps({ carrier: PROVIDER, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS }, [{
      id: 'direct',
      async run({ signal, remainingMs }) {
        const deadline = performance.now() + remainingMs;
        const get = (url: string) => fetchBounded(url, {
          signal, headers: { 'User-Agent': userAgentOf(environment.userAgent), Accept: 'text/html' },
        }, {
          provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), maxBytes: ACCUFRATE_MAX_BYTES,
          redirect: 'manual', fetcher: environment.fetcher, allowHttpStatuses: [...REDIRECTS, ...MOVED],
        });
        let reply = await get(accufrateTrackUrl(number));
        if (REDIRECTS.includes(reply.response.status)) {
          const next = tokenedAddress(reply.response.headers.get('location'), number);
          signal.throwIfAborted();
          reply = await get(next);
        }
        const { status } = reply.response;
        if (REDIRECTS.includes(status)) throw new TransportError(PROVIDER, 'accuFRATE redirected its tracking page again', { status });
        if (MOVED.includes(status)) throw new TransportError(PROVIDER, 'accuFRATE tracking page is unavailable', { status });
        return parseAccufratePage(decodeText(reply.bytes), number);
      },
    }]);
  };
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct'],
    track: (input, context) => lookup(input.number, context),
  };
};
