import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizePickuppSgNumber, parsePickuppSg, PICKUPP_SG_MAX_BYTES, PROVIDER } from './parser.js';

/** The gateway's public order lookup, which the merchant portal's tracking page asks without a key. */
export const PICKUPP_SG_ORDER = 'https://gateway.sg.pickupp.io/v2/public/backbone/order/';
const PORTAL = 'https://portal.sg.pickupp.io';
const MOVED = [301, 302, 303, 307, 308, 404];
const DEFAULT_BUDGET_MS = 20_000;

/** The lookup of one order number, as the portal makes it. */
export function pickuppSgOrderUrl(number: string): string {
  return `${PICKUPP_SG_ORDER}?${new URLSearchParams({ order_number: number, source: 'MP' })}`;
}

export class PickuppSgTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(pickuppSgOrderUrl(number), { method: 'GET', signal, headers: {
      Accept: 'application/json', Origin: PORTAL, Referer: `${PORTAL}/`, 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: PICKUPP_SG_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...MOVED, 400] });
    // An unknown order is the gateway's HTTP 400 with its error type; a redirect or a 404 is a moved route.
    if (response.status !== 200 && response.status !== 400) throw new TransportError(PROVIDER, 'Pickupp Singapore order lookup moved', { status: response.status });
    return parsePickuppSg(decodeText(bytes), number, response.status);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizePickuppSgNumber(raw);
    // A read that fails to reach the gateway, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PickuppSgTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
