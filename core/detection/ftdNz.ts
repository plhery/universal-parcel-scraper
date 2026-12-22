import { normalizeTrackingNumber } from './normalize.js';

/**
 * The supported FTD reference shapes, three letters and six digits, or NZ, a letter at most and seven digits,
 * without assigning an issuer from a shared short reference.
 */
export function isFtdNzReference(raw: string): boolean {
  return typeof raw === 'string' && raw.length <= 64 && /^(?:[A-Z]{3}\d{6}|NZ[A-Z]?\d{7})$/.test(normalizeTrackingNumber(raw));
}
