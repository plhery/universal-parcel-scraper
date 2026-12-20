import { recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { carrierErrorKind, InvalidInputError, NoHistoryError, NotFoundError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { DPDTracker } from '../dpd/adapter.js';
import { JADLOG_PROVIDER, readJadlogSite } from './site.js';
import { statusMap, TRACKER_WORDINGS } from './status.js';

/** The time Jadlog's tracker gets while Geopost can still answer after it. It answers in a second or two. */
const SITE_BEFORE_GROUP_MS = 8_000;

export class JadlogTracker {
  private readonly geopost: DPDTracker;

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    // The group's guest service records no steps of its own: it is this lookup's second one.
    this.geopost = new DPDTracker({ country: 'BR', fetcher: options.fetcher, userAgent: options.userAgent });
  }

  /** Jadlog's tracker alone, for a number already reduced to its fourteen digits or a collection code. */
  private site(number: string, context: { signal: AbortSignal; remainingMs: number }): Promise<CarrierResult> {
    return readJadlogSite(number, { fetcher: this.options.fetcher, userAgent: this.options.userAgent, signal: context.signal,
      timeoutMs: Math.max(1, Math.floor(Math.min(context.remainingMs, SITE_BEFORE_GROUP_MS))) });
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const { number, collection } = parcelNumber(raw);
    // A shipment the tracker is still preparing, which Geopost may already date.
    let preparing: CarrierResult | undefined;
    return runSteps({ carrier: 'jadlog', budgetMs: context.budgetMs ?? 30_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{
      id: 'direct',
      run: async ({ signal, remainingMs }) => {
        const result = await this.site(number, { signal, remainingMs });
        if (collection || !result.summary_only) return result;
        preparing = result;
        throw new NoHistoryError(JADLOG_PROVIDER, 'Jadlog is preparing the shipment', { reason: 'listed' });
      },
    }, {
      id: 'group',
      // The group's guest service when the tracker does not show the parcel. Its answer is a summary,
      // each milestone once and without places.
      // Geopost does not know a collection code, so the tracker's answer for one stands.
      recovers: (error) => !collection && !context.signal?.aborted && carrierErrorKind(error) !== null,
      run: async ({ signal, remainingMs, previousError }) => {
        try {
          // The catalog asks for no postcode, so Geopost answers without verifying the recipient.
          return inTrackerWording(await this.geopost.fetch(number, '', { signal, budgetMs: remainingMs }));
        } catch (error) {
          context.signal?.throwIfAborted();
          // The tracker's own answer stands for a shipment it is preparing.
          if (preparing) return preparing;
          // A number neither knows is Geopost's answer; a tracker that could not answer stays the failure.
          throw previousError instanceof NotFoundError ? error : previousError;
        }
      },
    }]);
  }

  /**
   * Jadlog's tracker shows only Jadlog's parcels, so one it lists is known. Otherwise Geopost's guest
   * service, which answers for the whole group, knows the parcel only in Brazil. A collection code is
   * the tracker's alone.
   */
  async recognize(raw: string, context: TrackingContext = {}) {
    const number = dpdParcelNumber(raw);
    const collection = number ? null : collectionCode(raw);
    if (!number && !collection) return { known: false };
    const started = performance.now();
    const remainingMs = () => Math.max(1, (context.budgetMs ?? 15_000) - (performance.now() - started));
    const signal = context.signal ?? new AbortController().signal;
    // A shipment the tracker is preparing is one it holds.
    const lookup = () => this.site((number ?? collection)!, { signal, remainingMs: remainingMs() }).then((result) => {
      if (result.summary_only) throw new NoHistoryError(JADLOG_PROVIDER, 'Jadlog is preparing the shipment', { reason: 'listed' });
      return result;
    });
    if (collection) return recognizeFromLookup(lookup);
    const listed = await recognizeFromLookup(lookup).catch(() => {
      context.signal?.throwIfAborted();
      return { known: false };
    });
    if (listed.known) return listed;
    return { known: await this.geopost.recognizes(number!, { signal: context.signal, budgetMs: remainingMs() }) };
  }
}

/**
 * Geopost's answer with the tracker's wording for the milestones the tracker shows, under DPD's code. A
 * milestone DPD's map leaves without a stage takes that wording's, and so does the parcel when its newest
 * milestone gives it.
 */
function inTrackerWording(result: CarrierResult): CarrierResult {
  const worded = (event: CarrierEvent) => (Object.hasOwn(TRACKER_WORDINGS, event.provider_code ?? '') ? TRACKER_WORDINGS[event.provider_code!] : undefined);
  if (!result.events?.some(worded)) return result;
  const events = result.events.map((event): CarrierEvent => {
    const description = worded(event);
    if (!description) return event;
    const stage = event.stage ? undefined : statusMap.stage(null, description);
    return { ...event, description, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
  });
  const newest = events[result.events.findIndex((event) => event.description === result.last_status_text)];
  return { ...result, events, ...(newest ? { last_status_text: newest.description } : {}),
    ...(!result.current_stage && newest?.stage ? { current_stage: newest.stage } : {}) };
}

/** Jadlog's collection code, nine digits, which its tracker's field also takes. */
function collectionCode(raw: string): string | null {
  return /^\d{9}$/.test(raw) ? raw : null;
}

/**
 * Labels print a check character after the fourteen digits; both sources take the digits. A
 * collection code goes to Jadlog's tracker alone.
 */
function parcelNumber(raw: string): { number: string; collection: boolean } {
  const number = dpdParcelNumber(raw);
  if (number) return { number, collection: false };
  const collection = collectionCode(raw);
  if (collection) return { number: collection, collection: true };
  throw new InvalidInputError(JADLOG_PROVIDER, 'Jadlog tracking numbers must contain 14 digits, with or without their check character, or be a nine-digit collection code');
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new JadlogTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'jadlog', recordsSteps: true, steps: ['direct', 'group'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
