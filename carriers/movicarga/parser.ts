/**
 * Movicarga's tracker on FarEye. Its Rastrear mi paquete button opens FarEye Canada's public search
 * page with Movicarga's key, which scopes the search to Movicarga's parcels; the search and the
 * statuses' reply are FarEye's, as E24's tracker answers them (`../e24metro-ca/fareye.ts`).
 */
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { classifyWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { fareyeToken, parseFarEye, type FarEyeTenant } from '../e24metro-ca/fareye.js';

export const PROVIDER = 'Movicarga';
export const CARRIER = 'movicarga';
export const MOVICARGA_ORIGIN = 'https://tracking-ca.fareye.co';
/** The `encodedString` of Movicarga's public search page, the same for every visitor. */
export const MOVICARGA_SEARCH_KEY = 'kyPd3DxzWOLuBmsT2unwGrN0GE2EX1gHltF6ATHwGaqxK0GP1g=='; // gitleaks:allow

// Movicarga publishes no layout: 4 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;

/** A Movicarga reference number, upper case and without spaces. */
export function normalizeMovicargaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** Movicarga's statuses carry wording only, in Spanish or English; the shared wording rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** Movicarga's search page, which its button opens without a language. */
export const MOVICARGA_TENANT: FarEyeTenant = {
  carrier: CARRIER, provider: PROVIDER, origin: MOVICARGA_ORIGIN, key: MOVICARGA_SEARCH_KEY, normalize: normalizeMovicargaNumber,
  stage: (wording) => {
    const worded = classifyWording(wording, 'in_transit');
    return worded.source === 'none' ? null : worded;
  },
  statusMap,
};

/** The token of the parcel's page in the search's reply, or `NO URL FOUND` as not found. */
export const movicargaToken = (body: string): string => fareyeToken(MOVICARGA_TENANT, body);

/** Movicarga's parcel from the reply of `get_last_mile_and_status_details`. */
export const parseMovicarga = (payload: unknown, raw: string): CarrierResult => parseFarEye(MOVICARGA_TENANT, payload, raw);
