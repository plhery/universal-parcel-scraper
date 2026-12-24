import { CarrierError, ChallengeError, IndeterminateError, NoHistoryError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { Recognition } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { evriUkUrnNames, normalizeEvriUkNumber, parseEvriUk } from './parser.js';

export const EVRI_UK_MOBILE_API = 'https://tracking.platform-apis.evri.com/v1';
/** The history service answered and confirmed no domestic parcel activity; the page asks the same service. */
export const EVRI_UK_UNCONFIRMED = 'parcel_unconfirmed';
/**
 * The reference lookup answered and holds no parcel under the barcode: Evri has not scanned the label yet,
 * or dropped the parcel as old, so the answer does not make it absent. The page asks the same service.
 */
export const EVRI_UK_UNKNOWN = 'portal_not_found';
/** Evri International's tracker, where the reference lookup sends the parcels that service carries. */
const EVRI_INTERNATIONAL_TRACKER = 'https://globaleco.app/track/';
const INTERNATIONAL_MESSAGE = 'Evri UK sends the parcel to Evri International\'s tracker';
const MAX_BYTES = 2_000_000;
// Shared guest-tracking application key, distributed with the maintainer's approval.
const APPLICATION_KEY = 'NpxtibhIgliySB4JRfjAQq2vytmiWGUQ';

/**
 * Evri's CDN refuses every all-digit reference with its own 403 page before the service reads it,
 * so none is sent: the refusal is the answer the request would get.
 */
function refuseDigits(number: string): void {
  if (/^\d+$/.test(number)) throw new ChallengeError('Evri UK', 'Evri UK\'s guest API refuses all-digit references');
}

function unconfirmed(): never {
  throw new IndeterminateError('Evri UK', 'Evri UK could not confirm a domestic parcel', { reason: EVRI_UK_UNCONFIRMED });
}

function unknown(): never {
  throw new IndeterminateError('Evri UK', 'Evri UK holds no parcel under the barcode', { reason: EVRI_UK_UNKNOWN });
}

export type MobileOptions = { fetcher?: typeof fetch; userAgent?: string; signal: AbortSignal; timeoutMs: number };

/** One request with the app's key, by `deadline` on the `performance.now()` clock. */
export async function requestEvriUk(url: URL, options: MobileOptions, deadline: number): Promise<{ status: number; payload: unknown }> {
  const { response, bytes } = await fetchBounded(url, { signal: options.signal,
    headers: { Accept: 'application/json', apiKey: APPLICATION_KEY, 'User-Agent': userAgentOf(options.userAgent) } }, {
    provider: 'Evri UK', maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())),
    fetcher: options.fetcher, allowHttpStatuses: [400, 401, 403, 404, 410],
  });
  if ([401, 403].includes(response.status)) throw new ChallengeError('Evri UK', 'Evri UK refused the tracking API key');
  let payload: unknown;
  try { payload = JSON.parse(decodeText(bytes)); } catch { payload = undefined; }
  // The service reports a reference it rejects as JSON; a bare status is the endpoint's.
  if (response.status !== 200 && !(isRecord(payload) && Array.isArray(payload.errors) && payload.errors.length)) {
    if ([404, 410].includes(response.status)) throw new TransportError('Evri UK', 'Evri UK tracking API is unavailable', { status: response.status });
    throw new UpstreamHttpError('Evri UK', response.status);
  }
  if (response.status === 200 && payload === undefined) throw new SchemaError('Evri UK', 'Evri UK returned invalid tracking data');
  return { status: response.status, payload };
}

async function guarded<T>(options: MobileOptions, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    options.signal.throwIfAborted();
    if (error instanceof NoHistoryError && error.deliveryCarrier === 'evri') {
      throw new NoHistoryError('Evri UK', INTERNATIONAL_MESSAGE, { reason: error.reason, deliveryCarrier: 'evri' });
    }
    // Transport diagnostics include the key, the barcode and recipient fields.
    // Preserve the failure contract without forwarding request or body data.
    if (error instanceof CarrierError) throw new CarrierError(error.kind, 'Evri UK', `Evri UK tracking failed (${error.kind})`, {
      status: error.status, retryAfterMs: error.retryAfterMs, reason: error.reason,
    });
    throw new TransportError('Evri UK', 'Evri UK tracking API request failed');
  }
}

function boundUrn(identifier: unknown, number: string): string {
  const urn = isRecord(identifier) ? identifier.urn : undefined;
  if (!evriUkUrnNames(urn, number)) throw new SchemaError('Evri UK', 'Evri UK did not return the requested parcel');
  return urn;
}

function identifiersOf(payload: unknown): unknown[] {
  const identifiers = isRecord(payload) ? payload.parcelIdentifiers : undefined;
  if (!Array.isArray(identifiers) || identifiers.length > 50) throw new SchemaError('Evri UK', 'Evri UK returned invalid parcel identifiers');
  return identifiers;
}

/** The barcode's history. `bound` hears the URN that names the parcel once its history is read. */
export function readEvriUkMobile(raw: string, options: MobileOptions & { bound?: (urn: string) => void }): Promise<CarrierResult> {
  const number = normalizeEvriUkNumber(raw);
  const deadline = performance.now() + options.timeoutMs;
  return guarded(options, async () => {
    refuseDigits(number);
    const reference = await requestEvriUk(new URL(`${EVRI_UK_MOBILE_API}/parcels/reference/${number}`), options, deadline);
    if (reference.status !== 200) unconfirmed();
    const identifiers = identifiersOf(reference.payload);
    if (!identifiers.length) unknown();
    // Several parcels or an international redirect do not settle one domestic parcel.
    const identifier: unknown = identifiers.length === 1 ? identifiers[0] : undefined;
    if (identifiers.length !== 1) unconfirmed();
    const redirect = isRecord(identifier) ? identifier.redirectUrl : undefined;
    if (redirect) {
      // A parcel Evri International carries is sent to that service's tracker under the same
      // barcode: the reference names it as the service to ask. Any other address settles nothing.
      if (redirect !== `${EVRI_INTERNATIONAL_TRACKER}${number}`) unconfirmed();
      boundUrn(identifier, number);
      throw new NoHistoryError('Evri UK', INTERNATIONAL_MESSAGE, { reason: EVRI_UK_UNCONFIRMED, deliveryCarrier: 'evri' });
    }
    const urn = boundUrn(identifier, number);
    const endpoint = new URL(`${EVRI_UK_MOBILE_API}/parcels/`);
    endpoint.searchParams.set('uniqueIds', urn);
    const history = await requestEvriUk(endpoint, options, deadline);
    if (history.status !== 200) unconfirmed();
    try {
      const result = parseEvriUk(history.payload, number, urn);
      options.bound?.(urn);
      return result;
    } catch (error) { if (error instanceof IndeterminateError) unconfirmed(); throw error; }
  });
}

/**
 * Whether Evri UK holds the barcode, from the reference lookup tracking starts
 * with. No parcel and a barcode the service rejects for its check digit are
 * unknown, and so is a parcel it redirects to Evri International's tracker.
 */
export function recognizeEvriUkMobile(raw: string, options: MobileOptions): Promise<Recognition> {
  const number = normalizeEvriUkNumber(raw);
  const deadline = performance.now() + options.timeoutMs;
  return guarded(options, async () => {
    refuseDigits(number);
    const reference = await requestEvriUk(new URL(`${EVRI_UK_MOBILE_API}/parcels/reference/${number}`), options, deadline);
    if (reference.status !== 200) {
      const errors = isRecord(reference.payload) && Array.isArray(reference.payload.errors) ? reference.payload.errors : [];
      if (reference.status === 400 && errors.length === 1 && isRecord(errors[0]) && errors[0].errorType === 'InvalidReferenceException') return { known: false };
      throw new IndeterminateError('Evri UK', 'Evri UK could not say whether it holds the parcel');
    }
    const identifiers = identifiersOf(reference.payload);
    if (!identifiers.length) return { known: false };
    if (identifiers.length > 1) throw new IndeterminateError('Evri UK', 'Evri UK holds several parcels under the barcode');
    if (isRecord(identifiers[0]) && identifiers[0].redirectUrl) return { known: false };
    boundUrn(identifiers[0], number);
    return { known: true, lastActivityAt: null };
  });
}
