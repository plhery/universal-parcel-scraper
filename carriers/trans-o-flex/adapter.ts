import type { AdapterFactory, TrackingContext, TrackingInput } from '../../core/adapter/index.js';
import { houseNumberText } from '../../core/catalog/houseNumber.js';
import { readTransOFlexTrackingUrl, type TransOFlexLink } from '../../core/catalog/urls.js';
import { ChallengeError, InputRequiredError, InvalidInputError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { isRecord } from '../../core/types.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  normalizeTransOFlexNumber, parseTransOFlex, PROVIDER, TRANS_O_FLEX_MAX_BYTES, transOFlexBarcodePostcode,
} from './parser.js';

export { normalizeTransOFlexNumber, parseTransOFlex, transOFlexBarcodePostcode } from './parser.js';

/** The guest search of the tracker on www.trans-o-flex.com/sendungsverfolgung, the insight receiver app's web version. */
export const TRANS_O_FLEX_API = 'https://insight.tof.de/tracking/v2/shipments';
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 15_000;
const POSTCODE = /^\d{4,5}$/;
const ADDRESS_MESSAGE = 'trans-o-flex shows a shipment only with the delivery postcode and house number';
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|AwsWafIntegration|awswaf\.com|captcha/i;

/** What the guest search is asked: the number, how the tracker reads it, and the delivery address's postcode and house number. */
export interface TransOFlexQuery {
  ref: string;
  type: 'barcode' | 'ref';
  zip: string;
  streetno: string;
}

/** A kept shipper link, read as the catalog's validator keeps it; one that is not for this number gives nothing. */
function linkOf(input: Pick<TrackingInput, 'trackingUrl'>, number: string): TransOFlexLink | null {
  if (typeof input.trackingUrl !== 'string' || !input.trackingUrl.trim()) return null;
  try {
    return readTransOFlexTrackingUrl(input.trackingUrl, number);
  } catch {
    return null;
  }
}

/**
 * The search for a parcel's inputs. The twenty-four-digit barcode carries the postcode; otherwise
 * the typed postcode, else the one a kept shipper link carries. The house number is the typed one,
 * else the link's. Without both the tracker shows nothing, so a missing one is asked for before any
 * request. The values are private: no message repeats them.
 */
export function transOFlexQuery(input: Pick<TrackingInput, 'number' | 'postcode' | 'houseNumber' | 'trackingUrl'>): TransOFlexQuery {
  const number = normalizeTransOFlexNumber(input.number);
  const link = linkOf(input, number);
  const typedPostcode = typeof input.postcode === 'string' ? input.postcode.trim() : '';
  if (typedPostcode && !POSTCODE.test(typedPostcode)) {
    throw new InvalidInputError(PROVIDER, 'trans-o-flex takes a four- or five-digit delivery postcode');
  }
  const zip = transOFlexBarcodePostcode(number) ?? (typedPostcode || link?.postcode);
  if (!zip) throw new InputRequiredError(PROVIDER, 'postcode', ADDRESS_MESSAGE);
  const typedHouse = typeof input.houseNumber === 'string' ? input.houseNumber.trim() : '';
  const typedHouseNumber = typedHouse ? houseNumberText(typedHouse) : null;
  if (typedHouse && !typedHouseNumber) throw new InvalidInputError(PROVIDER, 'trans-o-flex takes a house number such as 12, 12a or 12-14');
  const streetno = typedHouseNumber ?? link?.houseNumber;
  if (!streetno) throw new InputRequiredError(PROVIDER, 'houseNumber', ADDRESS_MESSAGE);
  // Shippers' links pass the barcode as one; the tracker's own form sends whatever is typed as a reference.
  return { ref: number, type: link?.type ?? (number.length === 24 ? 'barcode' : 'ref'), zip, streetno };
}

/** The guest search's address for a query, as the tracker builds it. */
export function transOFlexSearchUrl(query: TransOFlexQuery): string {
  return `${TRANS_O_FLEX_API}?${new URLSearchParams({ ref: query.ref, type: query.type, zip: query.zip, streetno: query.streetno,
    lang: 'de', detailed: 'true' })}`;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    // A JSON service answering with a page has been turned away.
    if (/^\s*</.test(body) || CHALLENGE.test(body.slice(0, 64_000))) {
      throw new ChallengeError(PROVIDER, 'trans-o-flex answered with a page instead of its tracking service', { cause });
    }
    throw new SchemaError(PROVIDER, 'trans-o-flex returned a reply that is not JSON', { cause });
  }
}

export class TransOFlexTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(query: TransOFlexQuery, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(transOFlexSearchUrl(query), { signal, headers: {
      Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: TRANS_O_FLEX_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 403, 404] });
    if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, 'trans-o-flex redirected its tracking service', { status: response.status });
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'trans-o-flex refused the lookup', { status: 403 });
    const text = decodeText(bytes);
    if (response.status === 404) {
      // The service words its refusals as JSON with HTTP 404; any other 404 is a moved route, not a missing shipment.
      let refusal: unknown = null;
      try { refusal = JSON.parse(text); } catch { /* Not the service's refusal. */ }
      if (!isRecord(refusal) || refusal.type !== 'error') throw new TransportError(PROVIDER, 'trans-o-flex tracking service is unavailable', { status: 404 });
      return parseTransOFlex(refusal, query.ref);
    }
    return parseTransOFlex(json(text), query.ref);
  }

  async fetch(input: TrackingInput, context: TrackingContext = {}): Promise<CarrierResult> {
    const query = transOFlexQuery(input);
    // A read that fails to reach the service, or hangs, is sent once more: the first try gets half
    // of the budget. An HTTP status or a reply is never sent again.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(query, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(query, signal, remainingMs)),
    ]);
  }
}

// No recognition: every lookup needs the delivery address, and an unknown number and a wrong
// address get the same answer.
export const adapter: AdapterFactory = (environment) => {
  const tracker = new TransOFlexTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input, context),
  };
};
