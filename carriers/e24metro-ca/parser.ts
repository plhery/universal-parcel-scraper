import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { FAREYE_MAX_BYTES, FAREYE_NOT_FOUND, fareyeJson, fareyeToken, isFarEyeBlocked, parseFarEye, type FarEyeTenant } from './fareye.js';
import { e24Stage, statusMap } from './status.js';

export const PROVIDER = 'E24';
export const CARRIER = 'e24metro-ca';
export const E24_MAX_BYTES = FAREYE_MAX_BYTES;
/** The search's whole reply for a number it holds no parcel for. */
export const E24_NOT_FOUND = FAREYE_NOT_FOUND;

export const E24_ORIGIN = 'https://tracking-ca.fareye.co';
/**
 * The `encodedString` of the public search page of E24's tracker on FarEye, the same for every visitor; the
 * search refuses a number without one.
 */
export const E24_SEARCH_KEY = 'Qg8NNI2PxmSa3TWy2asu6u3MzTI0ThS54ELjfozEWy2Wvg=='; // gitleaks:allow

// "363C38-8B1AA496": six and eight hexadecimal digits, in capitals; the tracker finds nothing for another form.
const HEX = /^[0-9A-F]{14}$/;

/** A number for E24's tracker: fourteen hexadecimal digits, written in capitals with a dash after the sixth. */
export function normalizeE24Number(raw: string): string {
  const digits = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!HEX.test(digits)) throw new InvalidInputError(PROVIDER, 'E24 numbers are six and eight hexadecimal digits');
  return `${digits.slice(0, 6)}-${digits.slice(6)}`;
}

/** E24's public search page on FarEye Canada, in English; its statuses are staged by E24's map. */
export const E24_TENANT: FarEyeTenant = {
  carrier: CARRIER, provider: PROVIDER, origin: E24_ORIGIN, key: E24_SEARCH_KEY, language: 'en', normalize: normalizeE24Number,
  stage: (wording) => {
    const stage = e24Stage(normalizeStatusWording(wording));
    return stage ? { stage, source: 'carrier_map' } : null;
  },
  statusMap,
};

/** Whether a reply is a block page instead of the tracker's. */
export const isE24Blocked = (body: string): boolean => isFarEyeBlocked(body);

/** The token of the parcel's page in the search's reply, or `NO URL FOUND` as not found. */
export const e24Token = (body: string): string => fareyeToken(E24_TENANT, body);

/** E24's parcel from the reply of `get_last_mile_and_status_details`. */
export const parseE24 = (payload: unknown, raw: string): CarrierResult => parseFarEye(E24_TENANT, payload, raw);

/** The tracker's reply as JSON, or the reason it is not one. */
export const e24Json = (body: string): unknown => fareyeJson(E24_TENANT, body);
