import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { InvalidInputError } from '../../core/errors/index.js';

/** ShipBob's own numbers: `SB` and fifteen letters or digits, as its tracker checks them. */
export const SHIPBOB_NUMBER = /^SB[A-Z0-9]{15}$/;

/** The number in capitals, as the tracker's reply gives it back. */
export function shipbobRequestNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!SHIPBOB_NUMBER.test(number)) throw new InvalidInputError('ShipBob', 'ShipBob numbers are SB and fifteen letters or digits');
  return number;
}
