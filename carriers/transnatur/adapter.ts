import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { readBlazorPage } from '../../core/transport/blazorCircuit.js';
import { normalizeTransnaturNumber, parseTransnatur, PROVIDER, transnaturPageState } from './parser.js';

/** TransNatur's customer portal, whose tracking page takes the number in its path. */
export const TRANSNATUR_TRACKER = 'https://portal.transnatur.com/crm/';
/** The app's SignalR hub, which renders its pages. */
export const TRANSNATUR_HUB = `${TRANSNATUR_TRACKER}_blazor`;

/** The tracking page for one number, which looks it up as it opens. */
export function transnaturPageUrl(number: string): string {
  return `${TRANSNATUR_TRACKER}track/${normalizeTransnaturNumber(number)}/`;
}

// The shell is under three kilobytes.
const SHELL_MAX_BYTES = 256 * 1024;

export class TransnaturTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeTransnaturNumber(raw);
    return runSteps({ carrier: 'transnatur', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => readBlazorPage({
        provider: PROVIDER, name: 'TransNatur', app: TRANSNATUR_TRACKER, page: transnaturPageUrl(number),
        shellMaxBytes: SHELL_MAX_BYTES, componentState: true,
        fetcher: this.options.fetcher, userAgent: this.options.userAgent, signal, deadline: performance.now() + remainingMs,
        // The page's scripts set up its widgets, and none of their results matters to the lookup. It looks the number
        // up as it opens, so a move elsewhere is not its answer.
        answer: ({ page, roots, started }) => {
          const html = roots.map((root) => page.html(root)).join('');
          const state = transnaturPageState(html);
          // An alert or an empty history counts once the page has opened, not while it loads.
          return state === 'shipment' || (state !== 'pending' && started) ? parseTransnatur(html, number) : undefined;
        },
      }) },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TransnaturTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'transnatur', recordsSteps: true, steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
