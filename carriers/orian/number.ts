import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { InvalidInputError } from '../../core/errors/index.js';

// A house number of the express tracker, nine digits and a digit once the hyphen is dropped.
const HOUSE = /^(\d{9})(\d)$/;

/** A house number as ten digits: as printed, `#########-#`, or typed without its hyphen. */
export function normalizeOrianNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!HOUSE.test(number)) throw new InvalidInputError('Orian', 'Orian house numbers are nine digits, a hyphen and a digit');
  return number;
}

/** The search key the tracker finds a house number by: with its hyphen, as the tracker prints it. */
export function orianSearchKey(raw: string): string {
  return normalizeOrianNumber(raw).replace(HOUSE, '$1-$2');
}
