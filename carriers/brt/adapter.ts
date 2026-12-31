import { accepted, readerLanguage, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, IndeterminateError, MaintenanceError, NotFoundError, SchemaError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ChronopostTracker } from '../chronopost/adapter.js';
import { DPDTracker } from '../dpd/adapter.js';
import { BRT_NOT_PROCESSED, brtDatedShipment, brtParcelListPath, brtShipmentYear, groupShipment, normalizeBrtNumber, partnerShipment, readBrt, stagedDpdLeg, withEstimate, withOnwardLeg, withOriginLeg, type BrtOriginPartner } from './parser.js';
import { readsBrtItalian } from './status.js';

const BASE = 'https://vas.brt.it/vas/';
/** The time kept for BRT's own answer when a partner's lookup runs out. */
const ORIGIN_RESERVE_MS = 500;
/** The stages of a parcel on its way, whose estimate the DPD group's guest service gives. */
const ON_THE_WAY = new Set(['accepted', 'in_transit', 'customs', 'out_for_delivery']);
/** The statuses BRT's gateway answers while the server behind it is down, as it is for a while most nights. */
const GATEWAY_FAILURES = new Set([502, 503, 504]);
/**
 * The time a page of BRT's gets while the DPD group's service can stand in for it. BRT answers in a couple of
 * seconds; on those nights its gateway can also hold a request for fifteen before answering, which would spend the
 * whole lookup.
 */
const PAGE_BEFORE_GROUP_MS = 8_000;

/** A partner's lookup of the number BRT tracks a parcel under. */
export type BrtOriginLookup = (number: string, context: TrackingContext) => Promise<CarrierResult>;

/** The BRTcode BRT gave a parcel it labelled again, from the code the sender printed, or null. */
export type BrtRelabelLookup = (code: string, context: TrackingContext) => Promise<string | null>;

/** The languages BRT's pages label scans in. */
export type BrtLanguage = 'en' | 'it';

export class BrtTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string;
    /** The lookups of partners that bring parcels from abroad, by the BRTcode they share. */
    origins?: Partial<Record<BrtOriginPartner, BrtOriginLookup>>;
    /** The DPD group's guest service, read while BRT's tracker is down. */
    group?: BrtOriginLookup;
    /** The year the shipment number must be of; one of another year is not found. */
    shipmentYear?: string;
    /** The DPD group's guest service, read for a fourteen-digit code BRT's labels do not carry. */
    relabeled?: BrtRelabelLookup } = {}) {}

  /**
   * `language` labels the scans. A page in Italian with a label the map has no
   * English for is asked again in English, which the map reads in full.
   */
  fetch(raw: string, context: TrackingContext = {}, language: BrtLanguage = 'en'): Promise<CarrierResult> {
    const number = normalizeBrtNumber(raw);
    const budgetMs = context.budgetMs ?? 15_000;
    const groupRoute = number.length === 14 && Boolean(this.options.group);
    const dated = brtDatedShipment(number);
    return runSteps({ carrier: 'brt', budgetMs, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      signal.throwIfAborted();
      const deadline = performance.now() + remainingMs;
      const page = async (url: string, form?: Record<string, string>): Promise<string> => {
        const left = deadline - performance.now();
        if (left <= 0) throw new BudgetExceededError('BRT', budgetMs);
        const { response, bytes } = await fetchBounded(url,
          { signal, headers: { 'User-Agent': userAgentOf(this.options.userAgent), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
            ...(form ? { method: 'POST', body: new URLSearchParams(form).toString() } : {}) },
          { provider: 'BRT', timeoutMs: Math.max(1, Math.floor(groupRoute ? Math.min(left, PAGE_BEFORE_GROUP_MS) : left)), maxBytes: 1_000_000,
            redirect: 'manual', allowHttpStatuses: [302, 404, 410], fetcher: this.options.fetcher });
        if (performance.now() >= deadline) throw new BudgetExceededError('BRT', budgetMs);
        signal.throwIfAborted();
        // While its tracker is down, BRT sends every page to a notice.
        if (response.status === 302 && /manutenzione/i.test(response.headers.get('location') ?? '')) {
          throw new MaintenanceError('BRT', "BRT's tracker is down for maintenance");
        }
        if (response.status !== 200) {
          // The status and a redirect's page, without its query, tell another notice from a missing page.
          const location = response.headers.get('location');
          let target = '';
          if (location) {
            try { const { host, pathname } = new URL(location, url); target = ` to ${host}${pathname}`; } catch { target = ' to an unreadable address'; }
          }
          throw new IndeterminateError('BRT', `BRT tracking endpoint is unavailable: HTTP ${response.status}${target}`);
        }
        const charset = /charset\s*=\s*["']?([A-Za-z0-9_-]+)/i.exec(response.headers.get('content-type') ?? '')?.[1]!.toLowerCase();
        if (charset && !['utf-8', 'utf8', 'iso-8859-1', 'windows-1252'].includes(charset)) throw new SchemaError('BRT', 'BRT response encoding changed');
        return decodeText(bytes, charset?.startsWith('utf') ? 'utf-8' : 'windows-1252');
      };
      const shipment = async (lang: BrtLanguage) => {
        if (number.length === 14) return readBrt(await page(`${BASE}sped_det_new.htm?brtCode=${number}&lang=${lang}`), number);
        if (number.length === 12) {
          const detail = await page(`${BASE}sped_det_show.hsm?lang=${lang}`,
            { Nspediz: number, referer: 'sped_numspe_par.htm', RicercaNumeroSpedizione: 'Ricerca', lang });
          const answer = readBrt(detail, number);
          const { shipmentYear } = this.options;
          if (shipmentYear && brtShipmentYear(detail) !== shipmentYear) throw new NotFoundError('BRT');
          return answer;
        }
        // A parcel ID goes through the form's customer parcel ID search. Its
        // result does not repeat the ID, so the shipment's parcel list must name it.
        const detail = await page(`${BASE}sped_det_show.hsm?lang=${lang}`, { referer: 'sped_numspe_par.htm', ChiSono: number,
          ClienteMittente: '', DataInizio: '', DataFine: '', RicercaChiSono: 'Ricerca', lang });
        const answer = readBrt(detail, number, await page(new URL(brtParcelListPath(detail, number), BASE).href));
        // A label's barcode is longer than the parcel ID BRT answers under.
        return /^\d{18}$/.test(raw.replace(/\s/g, ''))
          ? { ...answer, result: { ...answer.result, canonical_tracking_number: number } } : answer;
      };
      let read = await shipment(language);
      // An Italian label the map cannot read may be a scan only the English labels stage.
      if (language === 'it' && !read.result.events?.every((event) => readsBrtItalian(String(event.provider_status)))) {
        read = await shipment('en').catch(() => {
          context.signal?.throwIfAborted();
          return read;
        });
      }
      const { result, partner } = read;
      const lookup = number.length === 14 && partner && this.options.origins?.[partner];
      const budget = Math.floor(deadline - performance.now() - ORIGIN_RESERVE_MS);
      if (budget <= 0) return result;
      const partnerAnswer = async (ask: BrtOriginLookup) => ask(number, { signal, budgetMs: budget }).catch(() => {
        context.signal?.throwIfAborted();
        return null;
      });
      if (lookup) {
        // The partner's leg adds to BRT's answer, which stands without it.
        const leg = await partnerAnswer(lookup);
        return leg ? withOriginLeg(result, leg) : result;
      }
      // A parcel BRT sent abroad is on DPD's network before BRT copies a scan of the network
      // that delivers it: DPD's newer milestones, under the DPD number BRT gives, come first.
      const onward = read.onward;
      const dpd = this.options.origins?.dpd;
      if (onward && dpd && ON_THE_WAY.has(String(result.current_stage))) {
        const leg = await partnerAnswer((_, partnerContext) => dpd(onward, partnerContext));
        return leg ? withOnwardLeg(result, leg) : result;
      }
      // BRT's page seldom gives the day it expects the delivery on, and never the hours. While the
      // parcel is on its way, the DPD group's guest service, which dates a BRTcode it places in
      // Italy, adds only its estimate.
      const group = this.options.group;
      if (number.length !== 14 || !group || result.delivery_carrier || !ON_THE_WAY.has(String(result.current_stage))) return result;
      const dated = await partnerAnswer(group);
      return dated ? withEstimate(result, dated) : result;
    } }, {
      id: 'partner',
      // A BRTcode BRT has not processed names no partner yet. Chronopost or the
      // DPD network may already carry the parcel under it; an answer that does
      // not show it bound for Italy leaves BRT's inconclusive one.
      enabled: number.length === 14 && Boolean(this.options.origins?.chronopost || this.options.origins?.dpd),
      recovers: (error) => error instanceof IndeterminateError && error.reason === 'portal_not_found',
      run: async ({ signal, remainingMs, previousError }) => {
        const deadline = performance.now() + remainingMs;
        for (const partner of ['chronopost', 'dpd'] as const) {
          const lookup = this.options.origins?.[partner];
          const budget = Math.floor(deadline - performance.now());
          if (!lookup || budget <= 0) continue;
          const answer = await lookup(number, { signal, budgetMs: budget }).catch(() => {
            context.signal?.throwIfAborted();
            return null;
          });
          const shipment = answer && partnerShipment(answer);
          if (shipment) return shipment;
        }
        throw previousError;
      },
    }, {
      id: 'group',
      // While BRT's tracker is down, for maintenance, behind its gateway or out of reach, the DPD group's guest
      // service reads a BRTcode DPD places in Italy, each milestone once and without places. Any other answer
      // leaves the outage.
      enabled: groupRoute,
      recovers: (error) => error instanceof MaintenanceError
        || (error instanceof UpstreamHttpError && error.provider === 'BRT' && GATEWAY_FAILURES.has(error.status))
        || (error instanceof UpstreamNetworkError && error.provider === 'BRT'),
      run: async ({ signal, remainingMs, previousError }) => {
        const answer = await this.options.group!(number, { signal, budgetMs: remainingMs }).catch(() => {
          context.signal?.throwIfAborted();
          return null;
        });
        if (!answer) throw previousError;
        return groupShipment(answer);
      },
    }, {
      id: 'shipment',
      // Some senders and BRT's own search page write a shipment number after the two digits of its year. The BRTcode
      // page knows nothing of those fourteen digits; the shipment's page is the parcel's when BRT files it under that
      // year. A shipment BRT does not find, or one of another year, leaves BRT's negative.
      enabled: dated !== null,
      recovers: (error) => error instanceof NotFoundError && error.provider === 'BRT',
      run: ({ signal, remainingMs, previousError }) => new BrtTracker({ fetcher: this.options.fetcher, userAgent: this.options.userAgent,
        shipmentYear: dated!.year }).fetch(dated!.shipment, { signal, budgetMs: remainingMs }, language).catch((error: unknown) => {
        throw error instanceof NotFoundError || (error instanceof IndeterminateError && error.reason === 'portal_not_found') ? previousError : error;
      }),
    }, {
      id: 'relabel',
      // BRT labels some parcels again under a BRTcode of its own, and its page then knows nothing of the code the
      // sender printed. The DPD group's guest service files the parcel under that code: BRT's page for the BRTcode it
      // names is the parcel's history. When neither knows the code, BRT's negative stands; while the service cannot be
      // read, nobody has said whether the code was labelled again, and its failure is the answer.
      enabled: number.length === 14 && Boolean(this.options.relabeled),
      recovers: (error) => error instanceof NotFoundError && error.provider === 'BRT',
      run: async ({ signal, remainingMs, previousError }) => {
        const deadline = performance.now() + remainingMs;
        const code = await this.options.relabeled!(number, { signal, budgetMs: Math.floor(remainingMs / 2) });
        if (!code || code === number) throw previousError;
        const left = Math.floor(deadline - performance.now());
        if (left <= 0) throw new BudgetExceededError('BRT', Math.floor(remainingMs));
        const { fetcher, userAgent, origins, group } = this.options;
        return new BrtTracker({ fetcher, userAgent, origins, group }).fetch(code, { signal, budgetMs: left }, language).catch((error: unknown) => {
          throw error instanceof NotFoundError ? previousError : error;
        });
      },
    }]);
  }
}

export const adapter: AdapterFactory = environment => {
  const transport = { fetcher: environment.fetcher, userAgent: environment.userAgent };
  const chronopost = new ChronopostTracker(transport);
  // DPD's guest service answers for the whole group; Belgium's unit asks it alone.
  const dpd = new DPDTracker({ ...transport, country: 'BE' });
  const group = new DPDTracker({ ...transport, country: 'IT' });
  const relabeled: BrtRelabelLookup = (code, context) => group.originalCodeParcel(code, context);
  // Recognition reads BRT alone, and for a code BRT labelled again, BRT's page for the BRTcode the DPD group files it under.
  const tracker = new BrtTracker({ ...transport, recorder: environment.recorder, relabeled });
  const tracking = new BrtTracker({ ...transport, recorder: environment.recorder, origins: {
    chronopost: (number, context) => chronopost.fetch(number, context),
    dpd: (number, context) => dpd.fetch(number, '', context).then(stagedDpdLeg),
  }, group: (number, context) => group.fetch(number, '', context), relabeled });
  // BRT dates a collection or departure by the end of its round, and can enter it before then.
  return { id: 'brt', recordsSteps: true, plannedScans: true, steps: ['direct', 'partner', 'group', 'shipment', 'relabel'],
    track: (input, context) => tracking.fetch(input.number, context, readerLanguage(input, ['it']) ?? 'en'),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeBrtNumber(number)),
      // A code BRT is still to process settles nothing: BRT is asked again soon, not a day later.
      { inconclusive: (error) => error instanceof IndeterminateError && error.message === BRT_NOT_PROCESSED }) };
};
