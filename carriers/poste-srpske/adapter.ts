import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  isBlockedPage, normalizePosteSrpskeNumber, parsePosteSrpskePage, POSTE_SRPSKE_MAX_BYTES, PROVIDER, type PosteSrpskeAnswer,
} from './parser.js';

export { normalizePosteSrpskeNumber, parsePosteSrpskePage } from './parser.js';

/** The English form, sent as the referrer; it posts the number to the lookup page. */
export const POSTE_SRPSKE_FORM = 'https://www.postesrpske.com/track/tracktracel.html';
export const POSTE_SRPSKE_LOOKUP = 'https://www.postesrpske.com/track/tracktraceEN.php';

/**
 * One lookup as the form makes it. HTTP 200 carries rows; the page for a number nothing is known about
 * comes back with HTTP 502 and its two notices, which the parser reads.
 */
async function readPosteSrpske(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<PosteSrpskeAnswer> {
  const { response, bytes } = await fetchBounded(POSTE_SRPSKE_LOOKUP, {
    method: 'POST', signal, body: new URLSearchParams({ prbr: number }).toString(),
    headers: {
      Accept: 'text/html,application/xhtml+xml', 'Content-Type': 'application/x-www-form-urlencoded',
      Referer: POSTE_SRPSKE_FORM, 'User-Agent': userAgentOf(options.userAgent),
    },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: POSTE_SRPSKE_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (isBlockedPage(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200 && response.status !== 502) {
    throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
  }
  // A 502 is an answer only as the page for a number nothing is known about; any other 502 is an outage.
  if (response.status === 502) {
    try {
      parsePosteSrpskePage(body, number);
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
    }
    throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: 502 });
  }
  return parsePosteSrpskePage(body, number);
}

export class PosteSrpskeTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async lookup(raw: string, context: TrackingContext = {}): Promise<PosteSrpskeAnswer> {
    context.signal?.throwIfAborted();
    const number = normalizePosteSrpskeNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readPosteSrpske(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'poste-srpske', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }

  async fetch(raw: string, context: TrackingContext = {}) {
    return (await this.lookup(raw, context)).result;
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PosteSrpskeTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'poste-srpske', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    // The tracker shows the other Bosnian posts' rows too, so an item is Pošte Srpske's only once one of
    // its own offices or exchanges scanned it.
    recognize: (number, context) => recognizeFromLookup(async () => {
      const answer = await tracker.lookup(number, context);
      if (!answer.scannedByPosteSrpske) throw new NotFoundError(PROVIDER, `No ${PROVIDER} office scanned the item`);
      return answer.result;
    }, () => accepted(() => normalizePosteSrpskeNumber(number))),
  };
};
