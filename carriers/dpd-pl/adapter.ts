import { accepted, readerLanguage, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, carrierErrorKind, IndeterminateError, NotFoundError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import type { PickupHours } from '../../core/result/pickupHours.js';
import { runSteps } from '../../core/runner/index.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ChronopostTracker } from '../chronopost/adapter.js';
import { DPDTracker } from '../dpd/adapter.js';
import { sharedDpdAppService, type DpdAppService } from '../dpd-de/service.js';
import { DPD_FRANCE_UNIT } from '../dpd-fr/adapter.js';
import { continuedDpdPl, dpdPlPointIds, normalizeDpdPlNumber, parseDpdPl, PROVIDER, validateDpdPlBootstrap } from './parser.js';
import { dpdPlEnglish, isDpdPlExport, isDpdPlReturnStart } from './status.js';

const ORIGIN = 'https://tracktrace.dpd.com.pl';
const COOKIE = /^(JSESSIONID|__cf_bm)=([A-Za-z0-9._~:=+/-]{1,512})(?:;|$)/;
/** The path that opens a session in each language the page words scans in. */
const LANGUAGES = { en: '/EN', pl: '' } as const;

export type DpdPlLanguage = keyof typeof LANGUAGES;

/** DPD Poland's own waybill, thirteen digits and a letter, as against a fourteen-digit DPD parcel number. */
const WAYBILL = /^\d{13}[A-Z]$/;
const PARCEL = /^\d{14}$/;
/** The time the direct step keeps for itself after asking the onward carrier. */
const ONWARD_RESERVE_MS = 500;

/** A lookup of a DPD Poland waybill in DPD's group-wide guest service. */
export type DpdPlGroupLookup = (waybill: string, context: TrackingContext) => Promise<CarrierResult>;

/** A lookup of an exported parcel's number in Chronopost's tracker. */
export type DpdPlOnwardLookup = (number: string, context: TrackingContext) => Promise<CarrierResult>;

/** Whether DPD's group-wide guest service places an exported parcel at a French delivery depot or past it. */
export type DpdPlFranceLookup = (number: string, context: TrackingContext) => Promise<boolean>;

/** How many new addresses one lookup follows a parcel to. */
const READDRESSES = 3;

/** The number a parcel sent on to a new address goes on under. */
function readdressedTo(result: CarrierResult): string | undefined {
  const next = result.delivery_carrier === 'dpd-pl' ? result.delivery_tracking_number : undefined;
  return next && (WAYBILL.test(next) || PARCEL.test(next)) ? next : undefined;
}

/** The session the search page opens. It holds the page's language, which the lookup answers in. */
function sessionCookie(response: Response): string {
  const cookies = new Map<string, string>();
  for (const header of response.headers.getSetCookie()) {
    const match = COOKIE.exec(header);
    if (match) cookies.set(match[1]!, `${match[1]}=${match[2]}`);
  }
  if (!cookies.has('JSESSIONID')) throw new IndeterminateError(PROVIDER, 'DPD Poland did not open an anonymous session');
  return [...cookies.values()].join('; ');
}

export class DpdPlTracker {
  constructor(private readonly options: {
    fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; group?: DpdPlGroupLookup; onward?: DpdPlOnwardLookup;
    france?: DpdPlFranceLookup;
    /** DPD's app service, which holds the record of every country's Pickup points. */
    shops?: Pick<DpdAppService, 'parcelShop'>;
  } = {}) {}

  readonly #hours = new PointDirectory<PickupHours>(async ({ signal, timeoutMs }, id) => {
    const shop = await this.options.shops!.parcelShop(id, { signal: signal ?? AbortSignal.timeout(timeoutMs), timeoutMs });
    // Its session can still be opening: the point is asked again on a later check.
    if (!shop?.hours) throw new IndeterminateError(PROVIDER, 'DPD gave no hours for the pickup point');
    return shop.hours;
  });

  /** The hours of the Pickup point a parcel waits at, by the id the page's link to it gives. */
  async #withHours(result: CarrierResult, ids: ReadonlyMap<string, string>, leftMs: number, signal: AbortSignal | undefined): Promise<CarrierResult> {
    let hours: PickupHours | undefined;
    await withPointAddress(result, { leftMs, signal }, async (point, request) => {
      const id = this.options.shops && ids.get(point);
      hours = id ? await this.#hours.read(request, id) : undefined;
      return null;
    });
    return hours ? { ...result, pickup_hours: hours } : result;
  }

  /**
   * `language` words the scans. A Polish page with a wording the map has no
   * English for is asked again in English, which the map reads in full. A
   * waybill the tracker has no trace of is asked of DPD's group-wide guest
   * service, which holds some that the tracker does not show. A parcel whose
   * newest scan sends it outside Poland is asked of Chronopost, which is
   * named as the delivery carrier when it holds the parcel. Otherwise an
   * exported parcel still on its way names DPD France as its delivery carrier
   * when DPD's group service places it at a French delivery depot. A parcel
   * sent on to a new address is followed under its new number.
   */
  fetch(raw: string, context: TrackingContext = {}, language: DpdPlLanguage = 'en') {
    const number = normalizeDpdPlNumber(raw);
    const budgetMs = context.budgetMs ?? 15_000;
    const { group, onward, france } = this.options;
    return runSteps({ carrier: 'dpd-pl', budgetMs, signal: context.signal, recorder: this.options.recorder ?? NOOP_RECORDER },
      [{ id: 'direct', run: async ({ signal, remainingMs }) => {
        signal.throwIfAborted();
        const deadline = performance.now() + remainingMs;
        // Set back once the first history is read: a later lookup that hangs leaves time to give that history.
        let readBy = deadline;
        const read = async (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) => {
          const left = readBy - performance.now();
          if (left <= 0) throw new BudgetExceededError(PROVIDER, budgetMs);
          signal.throwIfAborted();
          const headers = { ...init.headers, 'User-Agent': userAgentOf(this.options.userAgent) };
          const { response, bytes } = await fetchBounded(`${ORIGIN}${path}`, { ...init, headers, signal }, {
            provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(left)), maxBytes: 1_000_000,
            redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 404, 410], fetcher: this.options.fetcher,
          });
          if (performance.now() >= readBy) throw new BudgetExceededError(PROVIDER, budgetMs);
          signal.throwIfAborted();
          // A missing page or a redirect says nothing about the parcel.
          if (response.status !== 200) throw new IndeterminateError(PROVIDER, 'DPD Poland tracking is unavailable');
          return { response, html: decodeText(bytes) };
        };
        const points = new Map<string, string>();
        const lookup = async (lang: DpdPlLanguage, asked = number) => {
          const page = await read(`${LANGUAGES[lang]}/findParcel`);
          validateDpdPlBootstrap(page.html);
          const reply = await read(`${LANGUAGES[lang]}/findPackage`, {
            method: 'POST', body: new URLSearchParams({ q: asked, typ: '1' }),
            headers: { Cookie: sessionCookie(page.response), 'X-Requested-With': 'XMLHttpRequest' },
          });
          const parsed = parseDpdPl(reply.html, asked);
          for (const [point, id] of dpdPlPointIds(reply.html)) points.set(point, id);
          return parsed;
        };
        const inLanguage = async (asked?: string) => {
          const first = await lookup(language, asked);
          // A Polish wording the map cannot read in English may be a scan only the English wording stages.
          return language === 'pl' && !first.events?.every(event => dpdPlEnglish(event.description ?? ''))
            ? await lookup('en', asked).catch(() => {
              context.signal?.throwIfAborted();
              return first;
            })
            : first;
        };
        let result = await inLanguage();
        readBy = deadline - ONWARD_RESERVE_MS;
        // A parcel sent on to a new address goes on under a new number here, which can be sent on in turn.
        const followed = new Set([number]);
        for (let next = readdressedTo(result); next && !followed.has(next) && followed.size <= READDRESSES; next = readdressedTo(result)) {
          const later = await inLanguage(next).catch((error: unknown) => {
            signal.throwIfAborted();
            // Its scans are missing here, unless the tracker says it has none yet.
            if (carrierErrorKind(error) !== 'not_found') result = { ...result, history_truncated: true };
            return null;
          });
          if (!later) break;
          followed.add(next);
          result = continuedDpdPl(result, later);
        }
        const events = result.events ?? [];
        const current = [...followed].at(-1)!;
        if (!PARCEL.test(current) || !events.some(event => isDpdPlExport(event.description ?? ''))) {
          return this.#withHours(result, points, deadline - performance.now(), context.signal);
        }
        const left = () => Math.floor(deadline - performance.now() - ONWARD_RESERVE_MS);
        // DPD Poland's page can end at the export scan while Chronopost goes on
        // with a parcel it delivers in France under the same fourteen digits.
        // Other DPD units hold none of its later scans, and Chronopost holds
        // no record of a parcel it does not deliver.
        if (onward && isDpdPlExport(events[0]?.description ?? '') && left() > 0) {
          const leg = await onward(current, { signal, budgetMs: left() }).catch(() => {
            signal.throwIfAborted();
            return null;
          });
          if (leg?.events?.length) return { ...result, delivery_carrier: 'chronopost', delivery_tracking_number: current };
        }
        // For a parcel DPD France delivers, this page and DPD's group service follow DPD France's
        // trace page late, its delivery included. The group service places the parcel at a
        // French delivery depot; a parcel delivered or on its way back needs no other tracker.
        if (!france || ['delivered', 'returned'].includes(result.current_stage ?? '')
          || events.some(event => isDpdPlReturnStart(event.description ?? '')) || left() <= 0) return result;
        const french = await france(current, { signal, budgetMs: left() }).catch(() => {
          signal.throwIfAborted();
          return false;
        });
        return french ? { ...result, delivery_carrier: 'dpd-fr', delivery_tracking_number: current } : result;
      } }, {
        id: 'group',
        enabled: Boolean(group) && WAYBILL.test(number),
        recovers: (error) => error instanceof NotFoundError,
        run: ({ signal, remainingMs }) => group!(number, { signal, budgetMs: remainingMs }),
      }]);
  }
}

export const adapter: AdapterFactory = environment => {
  // DPD's guest service answers for the whole group; Belgium's unit asks it alone.
  const group = new DPDTracker({ country: 'BE', fetcher: environment.fetcher, userAgent: environment.userAgent });
  const chronopost = new ChronopostTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  const options = { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent };
  const tracker = new DpdPlTracker({
    ...options,
    group: (waybill, context) => group.guest(waybill, context),
    onward: (number, context) => chronopost.fetch(number, context),
    france: (number, context) => group.deliversIn(number, DPD_FRANCE_UNIT, context),
    shops: sharedDpdAppService(environment),
  });
  // Recognition reads DPD Poland's tracker alone.
  const own = new DpdPlTracker(options);
  return { id: 'dpd-pl', recordsSteps: true, steps: ['direct', 'group'],
    track: (input, context) => tracker.fetch(input.number, context, readerLanguage(input, ['pl']) ?? 'en'),
    recognize: (number, context) => recognizeFromLookup(() => own.fetch(number, context), () => accepted(() => normalizeDpdPlNumber(number))) };
};
