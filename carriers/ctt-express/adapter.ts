import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { lastParcelOut } from '../../core/result/parcels.js';
import { runSteps } from '../../core/runner/index.js';
import { isNetworkFailure } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { cttExpressPackages, CttExpressTokenReply, normalizeCttExpressNumber, parseCttExpress, parseCttExpressCode } from './parser.js';

const ENDPOINT = 'https://wct.cttexpress.com/p_track_redis_v2.php';

/**
 * The share of the time left that the first read waits for. CTT's tracker answers some lookups only
 * after ten seconds or more, and a second request after a timeout is as slow, so the first read
 * waits for most of the budget; the rest is for a body that is not JSON or a request that failed fast.
 */
const FIRST_READ_SHARE = 0.8;

/** A body that is not JSON. */
class UnreadableReply extends SchemaError {}
/** An empty body, read once more before it stands for no shipment. */
class EmptyReply extends UnreadableReply {}

export class CttExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  fetch(raw: string, context: TrackingContext = {}) {
    const number = normalizeCttExpressNumber(raw);
    let empty = 0;
    const reply = async (code: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> => {
      signal.throwIfAborted();
      const url = new URL(ENDPOINT);
      url.searchParams.set('sc', code);
      const { response, bytes } = await fetchBounded(url, { signal, headers: { Accept: 'application/json',
        Origin: 'https://shipping-tracking.production.cloud2.cttexpress.com', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: 'CTT Express', timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: 1_000_000,
        allowHttpStatuses: [404, 410], fetcher: this.options.fetcher });
      if (response.status !== 200) throw new IndeterminateError('CTT Express', 'CTT Express tracking endpoint is unavailable');
      // An empty body is the answer for a number with no shipment, which the tracking page
      // reads as a shipment it has not located. A real parcel's lookup can fail once with a
      // body that is not JSON, so only a second empty read in a row is that answer.
      if (!bytes.length) {
        throw ++empty > 1 ? new NotFoundError('CTT Express', 'CTT Express has no shipment under this number')
          : new EmptyReply('CTT Express', 'CTT Express returned an empty tracking reply');
      }
      try { return parseJsonBytes(bytes, 'CTT Express'); }
      catch (cause) { throw new UnreadableReply('CTT Express', 'CTT Express returned invalid tracking JSON', { cause }); }
    };
    const read = async (signal: AbortSignal, timeoutMs: number) => {
      const until = performance.now() + timeoutMs;
      const payload = await reply(number, signal, timeoutMs);
      const packages = cttExpressPackages(payload, number);
      return packages.length ? lastParcelOut('CTT Express', packages, async (code) =>
        parseCttExpressCode(await reply(code, signal, until - performance.now()), code)) : parseCttExpress(payload, number);
    };
    // A body that is not JSON, like a request that fails to reach the service, is read once
    // more. So is the reply of a tracker without its own token, which costs a tenth of a second:
    // the request carries no token to renew, so the second read only helps when the tracker has just
    // renewed its own. Any other error reply is not read again.
    return runSteps({ carrier: 'ctt-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, remainingMs * FIRST_READ_SHARE) },
      { id: 'retry', recovers: (error) => error instanceof UnreadableReply || error instanceof CttExpressTokenReply || isNetworkFailure(error),
        run: ({ signal, remainingMs }) => read(signal, remainingMs) },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CttExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'ctt-express', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeCttExpressNumber(number))) };
};
