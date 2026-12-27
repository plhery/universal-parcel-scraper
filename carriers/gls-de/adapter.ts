
import { lookupBudget, readerLanguage, type AdapterFactory, type LookupBudget, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, InputRequiredError, NotFoundError, SchemaError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { withNetworkRetry } from '../../core/runner/networkRetry.js';
import { cleanScalar, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import {
  GLS_DETAIL_NOT_FOUND,
  GLS_OVERVIEW_NOT_FOUND,
  GLS_POSTCODE_MISMATCH,
  glsLastError,
  glsPostcodeMismatch,
  glsSwitzerlandDetailApiUrl,
  glsDeliveryReference,
  glsDetailParcelNumber,
  glsDetailRefusal,
  glsWithoutPostcode,
  glsSwitzerlandOverviewApiUrl,
  GLSSwitzerlandTrackingError,
  normalizeGLSSwitzerlandPostcode,
  normalizeGLSSwitzerlandTrackingNumber,
  parseGLSParcel,
  parseGLSSwitzerlandTrackingResponse,
  selectGLSDetail,
  selectGLSOverview,
} from '../gls-ch/adapter.js';
import { GLS_LANGUAGES, glsWorded, type GLSLanguage } from '../gls-ch/language.js';
import { withNationalPoint } from '../gls-ch/nationalPoint.js';
import { GLSShopDirectory } from '../gls-ch/shopHours.js';

// GLS's GROUP recipient service covers the parcels GLS delivers across its
// network, so the delivery postcode can be any country's. Keep the shared
// response parser.
const PROVIDER = 'GLS Germany tracking';
const CARRIER = 'GLS Germany';
const DEFAULT_TIMEOUT_MS = 15_000;

export interface GLSGermanyOptions {
  timeoutMs?: number;
  now?: () => number;
  /** Test seam; production uses the global fetch. */
  fetcher?: typeof fetch;
  userAgent?: string;
}

/** Kept as a named class: the host's grouped live suite asserts this error's name. */
export class GLSGermanyTrackingError extends NotFoundError {
  constructor() {
    super(CARRIER);
    this.name = 'GLSGermanyTrackingError';
  }
}

export class GLSGermanyTracker {
  readonly timeoutMs: number;
  readonly now: () => number;
  readonly #fetcher: typeof fetch | undefined;
  readonly #userAgent: string;
  readonly #shops: GLSShopDirectory;

  constructor(options: number | GLSGermanyOptions = {}) {
    const { timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now, fetcher, userAgent } = typeof options === 'number'
      ? { timeoutMs: options, now: Date.now, fetcher: undefined, userAgent: undefined }
      : options;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('GLS Germany timeout must be positive');
    this.timeoutMs = timeoutMs;
    this.now = now;
    this.#fetcher = fetcher;
    this.#userAgent = userAgentOf(userAgent);
    this.#shops = new GLSShopDirectory(fetcher, userAgent);
  }

  /** Read in English, the scans worded for a reader of `language` (`glsWorded`). */
  async fetch(rawTrackingNumber: string, rawPostcode: string, context: TrackingContext = {}, language: GLSLanguage | 'en' = 'en'): Promise<CarrierResult> {
    const number = normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber);
    // GLS Poland and Austria leave the postcode optional. A typed one is still checked before any request.
    const postcode = rawPostcode.trim() ? normalizeGLSSwitzerlandPostcode(rawPostcode, 'any') : null;
    // Two requests with a postcode, each with the full request timeout.
    const budget = lookupBudget(context, (postcode ? 2 : 1) * this.timeoutMs);
    const overview = await this.request(glsSwitzerlandOverviewApiUrl(number, this.now()), budget);
    // Validate the overview identity before resolving a Track ID to a parcel number.
    let summary: CarrierResult;
    try {
      summary = postcode ? parseGLSParcel(selectGLSOverview(overview, number)) : parseGLSSwitzerlandTrackingResponse(overview, number);
    } catch (error) {
      if (error instanceof GLSSwitzerlandTrackingError) throw new GLSGermanyTrackingError();
      throw error;
    }
    // Without the postcode the overview's status is the answer, as GLS's page shows it to anyone. It
    // holds no scans, so a fuller history from another source replaces it. An overview without a
    // status leaves only the postcode to ask for.
    if (!postcode) {
      if (summary.status === 'unknown') throw new InputRequiredError('GLS', 'postcode', 'GLS shows this parcel only with the recipient postcode');
      return glsWorded({ ...summary, summary_only: true, timezone: 'Europe/Berlin' }, language);
    }
    if (!isRecord(overview) || !Array.isArray(overview.tuStatus)) {
      throw new SchemaError(CARRIER, 'GLS Germany returned an invalid overview');
    }
    const parcel = selectGLSOverview(overview, number);
    // The parcel number, or the Track ID asked when GLS keeps it as the parcel's own number.
    const parcelNumber = parcel ? glsDetailParcelNumber(parcel, number) : null;
    if (!parcelNumber) {
      throw new SchemaError(CARRIER, 'GLS Germany did not return a numeric parcel number');
    }
    const owners = Array.isArray(parcel.owners) ? parcel.owners.filter(isRecord) : [];
    const owner = owners.find((row) => row.type === 'REQUEST');
    let detail: unknown;
    try {
      detail = await this.request(glsSwitzerlandDetailApiUrl(
        parcelNumber, postcode, this.now(), cleanScalar(owner?.code, 64), 'any',
      ), budget, true);
    } catch (error) {
      return glsWorded({ ...glsWithoutPostcode(glsDetailRefusal(error, parcelNumber, number), summary), timezone: 'Europe/Berlin' }, language);
    }
    let result: CarrierResult;
    let detailed: JsonObject;
    try {
      detailed = selectGLSDetail(detail, parcelNumber, number);
      result = parseGLSParcel(detailed);
    } catch (error) {
      if (error instanceof GLSSwitzerlandTrackingError) throw new GLSGermanyTrackingError();
      throw error;
    }
    result = await withNationalPoint(result, postcode, budget, { fetcher: this.#fetcher, userAgent: this.#userAgent, signal: context.signal });
    result = await this.#shops.withHours(result, detailed, { leftMs: budget.remainingMs(), signal: context.signal });
    // Both services use CET/CEST; expose the regional timezone to clients.
    return glsWorded({ ...result, ...glsDeliveryReference(summary), timezone: 'Europe/Berlin' }, language);
  }

  /**
   * Whether GLS Germany itself recognizes an ambiguous numeric shape. Used by
   * the host's carrier-detection route, which promotes a number to `gls-de`
   * only after this returns true; a provider failure must stay a failure.
   */
  async recognizes(rawTrackingNumber: string, context: TrackingContext = {}): Promise<boolean> {
    const number = normalizeGLSSwitzerlandTrackingNumber(rawTrackingNumber);
    const budget = lookupBudget(context, this.timeoutMs);
    try {
      const url = glsSwitzerlandOverviewApiUrl(number, this.now()).replace('/GROUP/en/', '/DE/en/');
      const overview = await this.request(url, budget);
      const result = parseGLSSwitzerlandTrackingResponse(overview, number);
      return result.status !== 'unknown';
    } catch (error) {
      if (error instanceof GLSGermanyTrackingError || error instanceof GLSSwitzerlandTrackingError) return false;
      throw error;
    }
  }

  /**
   * A request that fails to reach GLS, or hangs, is sent once more: the first gets at most half of
   * what is left, so the second fits in the rest.
   */
  private async request(url: string, budget: LookupBudget, detail = false): Promise<unknown> {
    const { response, bytes } = await withNetworkRetry(budget, (timeoutMs) => fetchBounded(url, {
      signal: budget.signal,
      headers: { Accept: 'application/json', Referer: 'https://gls-group.eu/EU/en/parcel-tracking', 'User-Agent': this.#userAgent },
    }, {
      provider: PROVIDER,
      timeoutMs: Math.min(this.timeoutMs, timeoutMs),
      maxBytes: 1_000_000,
      allowHttpError: true,
      ...(this.#fetcher ? { fetcher: this.#fetcher } : {}),
    }));
    // A challenge, rate limit or outage must not become "not found". GLS's own 404 for an expired
    // or unknown parcel does. On the detail request, its 404 for a postcode that does not match the
    // parcel the overview found asks for the postcode again, as on GLS Switzerland. Any other 404 is
    // inconclusive, since an HTTP error with that status would read as not found; other statuses
    // stay upstream errors.
    if (response.status === 404) {
      const code = glsLastError(bytes);
      if ((detail ? GLS_DETAIL_NOT_FOUND : GLS_OVERVIEW_NOT_FOUND).includes(code)) throw new GLSGermanyTrackingError();
      if (detail && GLS_POSTCODE_MISMATCH.includes(code)) throw glsPostcodeMismatch(CARRIER);
      // GLS's code, when it gives one, says which of its errors this was.
      const named = /^E\d{3}$/.test(code) ? ` (${code})` : '';
      throw new IndeterminateError(PROVIDER, `GLS returned HTTP 404 without its own not-found reply${named}`, { status: 404 });
    }
    if (!response.ok) throw new UpstreamHttpError(PROVIDER, response.status);
    return parseJsonBytes(bytes, PROVIDER);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new GLSGermanyTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'gls-de',
    steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, input.postcode ?? '', context, readerLanguage(input, GLS_LANGUAGES) ?? 'en'),
    recognize: async (number, context) => ({ known: await tracker.recognizes(number, context) }),
  };
};
