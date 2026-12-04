import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { InvalidInputError } from '../../core/errors/index.js';

/** DJG, the year, then four or eight digits, as the tracking page checks a number, without its hyphens. */
export const DJOULDE_LAYOUT = /^DJG(20\d{2})(\d{4}|\d{8})$/;

/**
 * The number as the page and its database take it, with the hyphens after DJG and the year: neither finds the
 * characters without them. Any other input is not a Djoulde Group number.
 */
export function djouldeNumber(raw: string): string {
  const parts = DJOULDE_LAYOUT.exec(typeof raw === 'string' && raw.length <= 40 ? normalizeTrackingNumber(raw) : '');
  if (!parts) throw new InvalidInputError('djoulde-group', 'Djoulde Group numbers are DJG, the year and four or eight digits');
  return `DJG-${parts[1]}-${parts[2]}`;
}
