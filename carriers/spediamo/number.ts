import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { InvalidInputError } from '../../core/errors/index.js';

/** A Spediamo shipment code without its hyphens: a letter and twelve digits. */
export const SPEDIAMO_LAYOUT = /^([A-Z]\d{3})(\d{3})(\d{3})(\d{3})$/;

/**
 * The code as Spediamo's tracker finds it: in capitals, in its four hyphenated groups, which the
 * tracker needs. Any other input is not a code Spediamo issues. Shared by the adapter's requests
 * and the tracking links.
 */
export function spediamoRequestCode(raw: string): string {
  const parts = SPEDIAMO_LAYOUT.exec(typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '');
  if (!parts) throw new InvalidInputError('Spediamo', 'Spediamo shipment codes are a letter and twelve digits');
  return parts.slice(1).join('-');
}
