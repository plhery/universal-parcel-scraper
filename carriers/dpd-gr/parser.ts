import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { isRecord } from '../../core/types.js';
import { parseMyDpdShipment } from '../dpd-ro/parser.js';

export const PROVIDER = 'DPD Greece';

/** MyDPD takes eleven-digit waybills, the Speedy group's; DPD Greece's own start with 6. */
export function normalizeDpdGrNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^\d{11}$/.test(number)) throw new InvalidInputError(PROVIDER, 'DPD Greece waybills are eleven digits');
  return number;
}

// The Bulgarian "the requested resource does not exist" page of the Speedy group's software, which
// DPD Greece's MyDPD answers with HTTP 404 for a waybill it does not know, and for a path that does not exist.
const MISSING_PAGE = /Заявеният ресурс не съществува/;
// The endpoint's reply for a shipment it held and has since dropped from its records.
const EXPIRED = /"reason"\s*:\s*"shipment-data-no-longer-available"/;
// Cloudflare's interstitial. MyDPD's own pages load Cloudflare's passive script, so it does not mark a challenge.
const CHALLENGE_PAGE = /<title>\s*Just a moment|_cf_chl_opt/i;

/** Read one reply of MyDPD's public track endpoint for the whole waybill: a shipment, a missing one, or a failure of its own kind. */
export function parseDpdGrReply(status: number, body: string, number: string): CarrierResult {
  if (status === 404) {
    if (MISSING_PAGE.test(body)) throw new NotFoundError(PROVIDER);
    if (EXPIRED.test(body.slice(0, 4_000))) throw new IndeterminateError(PROVIDER, 'DPD Greece no longer holds this shipment', { reason: 'history_expired' });
    throw new TransportError(PROVIDER, 'DPD Greece tracking endpoint is unavailable');
  }
  // A token the Turnstile check did not issue.
  if (status === 406) throw new ChallengeError(PROVIDER, 'DPD Greece refused its Turnstile check', { status });
  let payload: unknown;
  try {
    payload = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE_PAGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'DPD Greece answered with a browser challenge', { cause });
    throw new SchemaError(PROVIDER, 'DPD Greece returned invalid tracking JSON', { cause });
  }
  // The endpoint answers every waybill with an empty object when the request lacks the page's Turnstile token.
  if (isRecord(payload) && Object.keys(payload).length === 0) throw new ChallengeError(PROVIDER, 'DPD Greece answered without the shipment, as it does without its Turnstile token');
  return parseMyDpdShipment(payload, number, PROVIDER);
}
