import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { InvalidInputError } from '../../core/errors/index.js';

/** The numbers Walmart gives the parcels its own drivers deliver: `555` and seventeen digits. */
export const WALMART_NUMBER = /^555\d{17}$/;

/** The number as digits alone, as Walmart's reply gives it back. */
export function walmartRequestNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!WALMART_NUMBER.test(number)) throw new InvalidInputError('Walmart', 'Walmart numbers are 555 and seventeen digits');
  return number;
}
