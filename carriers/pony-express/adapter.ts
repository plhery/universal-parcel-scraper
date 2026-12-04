import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { parsePonyExpress, PONY_EXPRESS_MAX_BYTES, ponyExpressQueries, PROVIDER } from './parser.js';

export { parsePonyExpress, ponyExpressQueries } from './parser.js';

/**
 * The lookup behind the tracking page of Pony Express's Kazakh site, which reads the same waybills
 * as the Russian one. The Russian site puts every visitor through a ServicePipe check and answers
 * addresses outside its network's countries with HTTP 403.
 */
export const PONY_EXPRESS_LOOKUP = 'https://ponyexpress.kz/local/ajax/track.php';
/** The same lookup on the Belarusian site, asked once more when the Kazakh one cannot be reached. */
export const PONY_EXPRESS_MIRROR = 'https://ponyexpress.by/local/ajax/track.php';
const DEFAULT_BUDGET_MS = 20_000;
const CHALLENGE = /servicepipe|js-challenge|captcha/i;

export class PonyExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(url: string, forms: readonly string[], signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The page posts the numbers as `trace_ids[]`, with an empty `captcha_code` while its CAPTCHA is off.
    const body = new URLSearchParams([...forms.map((form) => ['trace_ids[]', form]), ['captcha_code', '']]);
    const { bytes } = await fetchBounded(url, { method: 'POST', body, signal, headers: {
      Accept: 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest',
      'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs, maxBytes: PONY_EXPRESS_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher });
    // The lookup answers JSON under an HTML content type.
    const text = decodeText(bytes);
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch (error) {
      if (CHALLENGE.test(text)) throw new ChallengeError(PROVIDER, 'Pony Express answered with a bot check');
      throw new SchemaError(PROVIDER, 'Pony Express returned a reply that is not JSON', { cause: error });
    }
    return parsePonyExpress(payload, forms);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const forms = ponyExpressQueries(raw);
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(PONY_EXPRESS_LOOKUP, forms, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(PONY_EXPRESS_MIRROR, forms, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PonyExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
