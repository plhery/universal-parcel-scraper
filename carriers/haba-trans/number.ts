import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { InvalidInputError } from '../../core/errors/index.js';

/** HTL, the year, then the shipment's digits, as Haba Trans Logistique prints a number, without its hyphens. */
export const HABA_LAYOUT = /^HTL(20\d{2})(\d{4,8})$/;

/**
 * The number as the tracker takes it, with the hyphens after HTL and the year: it finds no shipment under the
 * characters without them. Any other input is not a Haba Trans Logistique number.
 */
export function habaNumber(raw: string): string {
  const parts = HABA_LAYOUT.exec(typeof raw === 'string' && raw.length <= 40 ? normalizeTrackingNumber(raw) : '');
  if (!parts) throw new InvalidInputError('haba-trans', 'Haba Trans Logistique numbers are HTL, the year and the shipment digits');
  return `HTL-${parts[1]}-${parts[2]}`;
}
