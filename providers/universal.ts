/**
 * The universal discovery chain: what runs when no dedicated carrier adapter
 * can answer for a parcel.
 *
 * Default order is Ship24 -> 17TRACK -> UPU, with Postal Ninja after
 * the other aggregators only when the host enables it. A carrier with coverage
 * evidence (coverage.ts) gets its own order: fuller history first, HTTP before the
 * browser service within a tier, providers that answered with another parcel,
 * refused the format or keep the carrier for their subscribers left out, Postal
 * Ninja still after the other aggregators and only if the evidence shows its history. Validated China Post C/L numbers put
 * 17TRACK first and ten-digit numbers Ship24, unless the carrier left it out.
 * Each provider is asked once per lookup and the first usable history wins; one left while it
 * still read the carriers (Ordertracker, after its patience) is asked again after the others. The
 * per-parcel router remembers which provider answered, except UPU stays last
 * and requires a postal S10. The source names are persisted in routing state and must not change.
 *
 * This module owns the order and the aggregate failure; every protocol detail
 * lives in the provider folder next to it.
 */
import type { AdapterEnvironment, CarrierAdapter, TrackingContext } from '../core/adapter/index.js';
import { carrierIdFromName } from '../core/catalog/hints.js';
import { normalizeTrackingNumber } from '../core/detection/normalize.js';
import { isBankAccountNumber } from '../core/detection/bankAccount.js';
import { isPlaceholderNumber } from '../core/detection/placeholder.js';
import { USPS_ROUTING_BARCODE, uspsPackageIdentifier } from '../core/detection/usps.js';
import { BudgetExceededError, IndeterminateError, InvalidInputError, NoHistoryError, stillReadingMs } from '../core/errors/index.js';
import type { CarrierResult } from '../core/result/index.js';
import { namesOneOf, parcelOwners } from '../core/result/partial.js';
import { readLateRegistrations } from '../core/result/registration.js';
import { nameExchangeOffices } from '../places/index.js';
import { readPartnerPreAdvice } from '../places/preAdvice.js';
import { readLateAcceptances } from './shared/acceptance.js';
import { datedScans } from './shared/dated.js';
import { withVintedGoDrop } from './shared/hubDrop.js';
import { withoutMinuteCopies, withoutPlacelessCopies, withoutRepeatedScans } from '../core/result/repeats.js';
import { withoutSecondWordings } from '../core/result/twoWordings.js';
import { readAnsweredProblems } from '../core/result/answered.js';
import { readBookedDay } from '../core/result/booked.js';
import { readRoundHours, readUspsRounds } from '../core/result/round.js';
import { readWaiting } from '../core/result/waiting.js';
import { holdingPoint } from '../core/result/relayed.js';
import { withUspsLabels } from '../core/result/uspsSentence.js';
import { withPlainWords } from '../core/result/plainWords.js';
import { withReturnStates } from '../core/status/returnState.js';
import { NOOP_RECORDER } from '../core/telemetry/index.js';
import { TrawlClient } from '../core/transport/index.js';
import { adapter as postalNinjaAdapter } from './postal-ninja/adapter.js';
import { adapter as seventeenTrackAdapter } from './seventeentrack/adapter.js';
import { adapter as ordertrackerAdapter } from './ordertracker/adapter.js';
import { adapter as ship24Adapter } from './ship24/adapter.js';
import { adapter as track718Adapter } from './track718/adapter.js';
import { adapter as track123Adapter } from './track123/adapter.js';
import { adapter as upuAdapter } from './upu/adapter.js';
import { numberOf, type UniversalSource as Source } from './shared/result.js';
import { withReturnTrip, withStoppedParcel } from './shared/returnTrip.js';
import { withOneWording } from './shared/restated.js';
import { withScopedWording } from './shared/scoped.js';
import { withoutScriptCopies } from './shared/scripts.js';

export { parse17TrackResponse, SeventeenTrackLookupError, SeventeenTrackNoHistoryError, SeventeenTrackQuotaError, SeventeenTrackRefusedCarrierError, SeventeenTrackVerificationError } from './seventeentrack/adapter.js';
export { parsePostalNinjaResponse } from './postal-ninja/adapter.js';
export { parseShip24Response } from './ship24/adapter.js';
export { TrackingCaptureError } from './shared/capture.js';
export type { UniversalSource } from './shared/result.js';

export * from './plan.js';
import { linkTokenKept } from './linkToken.js';
import { dhlPolandPoint } from '../carriers/dhl-ecommerce-pl/status.js';
import { jAndTCnPickupPoint } from '../carriers/j-and-t-cn/wording.js';
import { ytoPickupPoint } from '../carriers/yto/wording.js';
import { posteItalianePoint } from '../carriers/poste-italiane/point.js';
import { universalPlan, universalSourceBudget, universalSourcePatience } from './plan.js';

/**
 * A source is asked only with this much budget left. A provider that runs out
 * of time returns a few milliseconds before the deadline, because its timers
 * round down to whole milliseconds, and none answers in less.
 */
const MIN_SOURCE_BUDGET_MS = 50;
/** The longest number providers are asked about only for a named carrier. */
const SHORT_NUMBER_LENGTH = 7;

/** What reads the pickup point from the sentence or the place that providers pass on: carriers' own readers, then the couriers' in China. */
export const POINT_READERS = [dhlPolandPoint, jAndTCnPickupPoint, ytoPickupPoint, posteItalianePoint, holdingPoint];

const FACTORIES = {
  'Ship24': ship24Adapter,
  'Postal Ninja': postalNinjaAdapter,
  '17TRACK': seventeenTrackAdapter,
  'UPU': upuAdapter,
  'Track718': track718Adapter,
  'Track123': track123Adapter,
  'Ordertracker': ordertrackerAdapter,
} as const satisfies Record<Source, unknown>;

interface SourceFailure {
  source: Source;
  reason: string;
  error: unknown;
}

/**
 * Whether an answer about a number of seven characters or fewer, sent only with its carrier, is
 * that carrier's parcel. Providers guess the carrier of such a number themselves (Ship24 and
 * 17TRACK until they miss), so the answer must name the carrier or another
 * network of its brand. It can name the partner the parcel is handed to (`parcelOwners`) when it
 * names the carrier's own leg too. A checksum-valid S10 number is any postal operator's.
 */
function carriersParcel(result: CarrierResult, carrier: string, number: string): boolean {
  const owners = parcelOwners(carrier, number, result);
  if (!owners) return true;
  const named = result.discovered_carrier;
  if (typeof named !== 'string') return false;
  if (namesOneOf(named, [carrier])) return true;
  const reported = Array.isArray(result.reported_carriers) ? result.reported_carriers : [];
  return namesOneOf(named, owners) && reported.some((name) => {
    const id = typeof name === 'string' ? carrierIdFromName(name) : undefined;
    return id !== undefined && namesOneOf(id, [carrier]);
  });
}

export class UniversalTrackingError extends AggregateError {
  constructor(readonly failures: ReadonlyArray<SourceFailure>) {
    super(failures.map(({ error }) => error), `Automatic carrier lookup could not retrieve tracking history. ${failures.map(
      ({ source, reason }) => `${source}: ${reason}`,
    ).join('; ')}`);
    this.name = 'UniversalTrackingError';
  }
}

export interface UniversalTrackerOptions {
  providers?: readonly Source[];
  /** The browser service endpoint; overrides `environment.trawl`. An empty string disables it. */
  trawlUrl?: string;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  executablePath?: string;
  enablePostalNinja?: boolean;
  /** Test seam replacing the two local-browser providers. */
  browserLookup?: (source: 'Postal Ninja' | 'Ship24', number: string) => Promise<CarrierResult>;
  /** What the host gives every adapter: browser service, telemetry sink, flags. */
  environment?: Partial<AdapterEnvironment>;
}

/**
 * A number of letters alone is an id a reader added that no carrier's rule claims. Only a parcel filed under no
 * carrier sends it; a carrier's parcel of that shape is left to its own adapter, as before.
 */
function refuseLettersWithCarrier(source: string, number: string, carrier: string | null | undefined): void {
  if (/^[A-Z]+$/.test(number) && carrier && carrier !== 'unknown') {
    throw new InvalidInputError(source, 'A number of letters alone is sent only without its carrier', { reason: 'letters_only' });
  }
}

export class UniversalTracker {
  private readonly instances = new Map<Source, CarrierAdapter>();
  constructor(readonly options: UniversalTrackerOptions = {}) {
    if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
      throw new TypeError('Universal tracking timeout must be positive');
    }
  }

  /**
   * Look up one number through the whole chain. `postcode` is the parcel's
   * stored delivery postcode, if the user supplied one: it is forwarded into
   * every provider's track input. 17TRACK submits it through the browser's postcode form.
   * `countryHint` is accepted for compatibility and no longer read. `carrier` is the
   * catalog carrier the parcel is filed under, a hint for providers that can be
   * asked about one carrier (see `TrackingInput.carrier`).
   * The caller's budget covers the whole chain and its signal ends it.
   */
  async fetch(trackingNumber: string, postcode?: string | null, context: TrackingContext = {}, countryHint?: string | null, carrier?: string | null): Promise<CarrierResult> {
    refuseLettersWithCarrier('Tracking', numberOf(trackingNumber), carrier);
    context.signal?.throwIfAborted();
    const deadline = context.budgetMs === undefined ? Infinity : performance.now() + context.budgetMs;
    const failures: SourceFailure[] = [];
    const sources = universalPlan({ carriers: [carrier], trackingNumber, enablePostalNinja: this.options.enablePostalNinja,
      enableTrack123: this.options.providers?.includes('Track123') }).sources.filter(source => (this.options.providers ?? ['UPU']).includes(source));
    // A provider left while it still read the carriers is asked again after the others, with its whole budget.
    const visits: Array<{ source: Source; again?: true }> = sources.map((source) => ({ source }));
    for (const [index, { source, again }] of visits.entries()) {
      const remaining = deadline - performance.now();
      if (remaining < MIN_SOURCE_BUDGET_MS) {
        failures.push({ source, reason: 'the lookup budget was spent first', error: new BudgetExceededError(source, context.budgetMs!) });
        continue;
      }
      const others = !again && index < visits.length - 1;
      try {
        return await this.fetchSource(source, trackingNumber,
          Math.min(remaining, this.options.timeoutMs ?? (others ? universalSourcePatience(source) : universalSourceBudget(source))),
          postcode, null, context.signal, countryHint, carrier);
      } catch (error) {
        if (context.signal?.aborted) throw context.signal.reason;
        if (others && stillReadingMs(error) !== undefined) visits.push({ source, again: true });
        else failures.push({ source, reason: 'history unavailable; try again later or open the tracking website', error });
      }
    }
    throw new UniversalTrackingError(failures);
  }

  async fetchSource(source: Source, trackingNumber: string, timeoutMs = this.options.timeoutMs ?? universalSourceBudget(source), postcode?: string | null, timezone?: string | null, signal?: AbortSignal, countryHint?: string | null, carrier?: string | null): Promise<CarrierResult> {
    // Providers get the normalized number, as from createTracker(), however the caller stored it.
    const normalized = normalizeTrackingNumber(numberOf(trackingNumber));
    refuseLettersWithCarrier(source, normalized, carrier);
    // A USPS routing barcode opens with the recipient's ZIP code. Providers are
    // asked for the package identifier after it, the number USPS tracks, and
    // bind their answer to it. Without a single identifier neither the barcode
    // nor its readings are sent, and the lookup is left to USPS's adapter.
    // Detection still reads the barcode as typed.
    const pic = uspsPackageIdentifier(normalized);
    if (!pic && USPS_ROUTING_BARCODE.test(normalized)) {
      throw new IndeterminateError(source, 'A USPS routing barcode without a single package identifier is not sent',
        { reason: 'usps_routing_barcode' });
    }
    const number = pic ?? normalized;
    // An Amazon order's number is its share link's token, which opens the order to whoever holds it:
    // no provider is sent it, nor a number of its shape without another carrier named for it.
    if (linkTokenKept(carrier, number)) {
      throw new InvalidInputError(source, 'A link token is not sent', { reason: 'link_token' });
    }
    // Providers merge other people's shipments under a placeholder such as 123456789.
    if (isPlaceholderNumber(number)) {
      throw new InvalidInputError(source, 'A placeholder number is not sent', { reason: 'placeholder_number' });
    }
    // An IBAN is private and no parcel's. Its reason is the placeholder's: a consumer says the same of both.
    if (isBankAccountNumber(number)) {
      throw new InvalidInputError(source, 'A bank account number is not sent', { reason: 'placeholder_number' });
    }
    // Many carriers issue a number this short. A provider guesses which one from the number alone, and
    // its guess can change from one lookup to the next, each time with another shipment's history.
    if (number.length <= SHORT_NUMBER_LENGTH && (!carrier || carrier === 'unknown')) {
      throw new NoHistoryError(source, 'A number this short is not sent without its carrier', { reason: 'short_number' });
    }
    // Track123 reads the courier page of the carrier it is given and names that carrier whatever the
    // courier finds, so it cannot show that a number this short is the carrier's own rather than a
    // shipper's reference the courier also searches: DHL's page answered seven digits that way with
    // another shipper's parcel.
    if (number.length <= SHORT_NUMBER_LENGTH && source === 'Track123') {
      throw new NoHistoryError(source, 'Track123 names the carrier it is asked about, so a number this short is not sent', { reason: 'short_number' });
    }
    const result = this.options.browserLookup && (source === 'Postal Ninja' || source === 'Ship24')
      ? await this.options.browserLookup(source, number)
      : await this.provider(source).track({ number, postcode: postcode ?? null, timezone: timezone ?? null, countryHint: countryHint ?? null,
        carrier: carrier ?? null }, { budgetMs: timeoutMs, signal });
    // A history whose scans all lack an instant can't be placed on a timeline or weighed
    // against another provider's, so it isn't an answer. It still says who carries the
    // parcel, and that carrier may date the scans itself. An answer without scans keeps
    // its stage and carrier as before. UPU's local clocks are by design, and so are the
    // days of a carrier that gives its scans no clock.
    if (source !== 'UPU' && result.events?.length && !datedScans(result).length) {
      throw new IndeterminateError(source, 'No dated tracking events', { reason: 'undated_history',
        ...(typeof result.discovered_carrier === 'string' ? { discoveredCarrier: result.discovered_carrier } : {}) });
    }
    if (number.length <= SHORT_NUMBER_LENGTH && !carriersParcel(result, carrier!, number)) {
      throw new NoHistoryError(source, `${source} names another carrier, or none, for a number this short`, { reason: 'unattributed_history' });
    }
    const history = readBookedDay(readRoundHours(readUspsRounds(withoutMinuteCopies(withoutScriptCopies(
      withUspsLabels(withScopedWording(withOneWording(withPlainWords(result), source), source)), source)))));
    return readWaiting(nameExchangeOffices(readAnsweredProblems(withReturnStates(withVintedGoDrop(withStoppedParcel(withReturnTrip(readLateAcceptances(readPartnerPreAdvice(carrier,
      readLateRegistrations(withoutPlacelessCopies(withoutSecondWordings(withoutRepeatedScans(history, { distinguishCodes: true })),
        { distinguishCodes: true })))), carrier)), carrier)))), POINT_READERS);
  }

  /** One provider adapter, built from this tracker's environment. */
  private provider(source: Source): CarrierAdapter {
    let instance = this.instances.get(source);
    if (!instance) { instance = FACTORIES[source](this.environment()); this.instances.set(source, instance); }
    return instance;
  }

  private environment(): AdapterEnvironment {
    const partial = this.options.environment ?? {};
    const fetcher = partial.fetcher ?? this.options.fetcher;
    return {
      fetcher,
      userAgent: partial.userAgent,
      trawl: this.trawl(fetcher, partial),
      trawlRoutes: partial.trawlRoutes,
      egressPools: partial.egressPools,
      browserExecutablePath: partial.browserExecutablePath ?? this.options.executablePath ?? null,
      recorder: partial.recorder ?? NOOP_RECORDER,
      env: partial.env ?? {},
    };
  }

  private trawl(fetcher: typeof fetch | undefined, partial: Partial<AdapterEnvironment>): TrawlClient | null {
    const configured = this.options.trawlUrl;
    if (configured !== undefined) return configured ? new TrawlClient(configured, fetcher) : null;
    if (partial.trawl !== undefined) return partial.trawl;
    return TrawlClient.fromEnvironment(partial.env ?? {}, fetcher);
  }
}
