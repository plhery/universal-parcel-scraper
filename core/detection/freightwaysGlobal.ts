import { normalizeTrackingNumber } from './normalize.js';

/** References supported by this carrier's public guest route, without establishing ownership. */
export function isFreightwaysGlobalReference(raw: string): boolean {
  return typeof raw === 'string' && raw.length <= 64 && /^(?:(?:NZC|PHC)\d{9}|GSS\d{6,20}|\d{1,12}(?:NZC|PHC)\d{9})$/.test(normalizeTrackingNumber(raw));
}

/** The New Zealand courier label an import Freightways Global clears is delivered under: NZ Couriers' or Post Haste's. */
export function isFreightwaysGlobalLabel(raw: string): boolean {
  return /^(?:NZC|PHC)\d{9}$/.test(raw);
}
