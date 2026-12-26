import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { InvalidInputError } from '../../core/errors/index.js';

/**
 * Shippit's own numbers: `PP` and eleven random letters or digits. Digits all the way would be a
 * counter, and nine of them before a country's two letters a postal item number, so neither is one.
 */
export const SHIPPIT_NUMBER = /^PP(?!\d{9})[A-Z0-9]{11}$/;

/** The number in capitals, as the tracker's reply gives it back; the tracker takes either case. */
export function shippitRequestNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!SHIPPIT_NUMBER.test(number)) throw new InvalidInputError('Shippit', 'Shippit numbers are PP and eleven letters or digits');
  return number;
}
