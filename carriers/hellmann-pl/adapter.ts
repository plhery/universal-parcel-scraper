import type { AdapterFactory } from '../../core/adapter/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeHellmannPlNumber, parseHellmannPl, PROVIDER } from './parser.js';

const TRACKER = 'https://info.hwl.pl/tt/';
const MAX_BYTES = 1_000_000;

export const adapter: AdapterFactory = environment => ({
  id: 'hellmann-pl', recordsSteps: true, steps: ['direct', 'retry'],
  async track(input, context = {}) {
    context.signal?.throwIfAborted();
    const number = normalizeHellmannPlNumber(input.number);
    const url = new URL(TRACKER);
    url.searchParams.set('searchKey', number);
    const read = async (signal: AbortSignal, timeoutMs: number) => {
      // The search redirects to the order's own page. The cookie is the page's language, which the parser's labels are in.
      const { bytes } = await fetchBounded(url, { signal,
        headers: { Accept: 'text/html', Cookie: 'CacheLang=EN', 'User-Agent': userAgentOf(environment.userAgent) } },
      { provider: PROVIDER, timeoutMs, maxBytes: MAX_BYTES, redirect: 'follow', fetcher: environment.fetcher });
      return parseHellmannPl(decodeText(bytes), number);
    };
    return runSteps({ carrier: 'hellmann-pl', recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 20_000 }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  },
});
