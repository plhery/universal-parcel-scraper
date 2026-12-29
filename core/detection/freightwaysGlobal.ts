import { normalizeTrackingNumber } from './normalize.js';

/** References supported by this carrier's public guest route, without establishing ownership. */
export function isFreightwaysGlobalReference(raw: string): boolean {
  return typeof raw === 'string' && raw.length <= 64 && /^(?:(?:NZC|PHC)\d{9}(?:0[1-9]|[1-9]\d)?|GSS\d{6,20}|\d{1,12}(?:NZC|PHC)\d{9})$/.test(normalizeTrackingNumber(raw));
}

/**
 * The label of a parcel's barcode, which prints the label and two digits that count the parcel, as Freightways
 * Global's page lists its parcels. Any other number stays as it is.
 */
export function freightwaysLabelOf(number: string): string {
  return /^((?:NZC|PHC)\d{9})(?:0[1-9]|[1-9]\d)$/.exec(number)?.[1] ?? number;
}

/** The New Zealand courier label an import Freightways Global clears is delivered under: NZ Couriers' or Post Haste's. */
export function isFreightwaysGlobalLabel(raw: string): boolean {
  return /^(?:NZC|PHC)\d{9}$/.test(raw);
}
