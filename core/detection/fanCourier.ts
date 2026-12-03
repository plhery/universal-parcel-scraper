import { normalizeTrackingNumber } from './normalize.js';

/**
 * FAN's guest lookup accepts its AWB and the 24-digit collo barcode of a parcel the EURODIS network hands it,
 * not every partner barcode identifying a parcel.
 */
export function isFanCourierReference(raw: string): boolean {
  return typeof raw === 'string' && /^(?:\d{13}|\d{24})$/.test(normalizeTrackingNumber(raw));
}
