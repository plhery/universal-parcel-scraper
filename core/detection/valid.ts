/**
 * What may be a tracking number.
 *
 * What it is: the shape gate the facade, the HTTP server and the input parser
 * apply before a carrier is asked.
 * What it is not: no proof that a parcel exists, no carrier decision and no
 * provider I/O.
 */
import { detectCarrierMatch } from './detect.js';
import { normalizeTrackingNumber } from './normalize.js';

function hasTrackingShape(normalized: string): boolean {
  return normalized.length >= 4
    && normalized.length <= 40
    // Letters and digits, with one underscore inside as Better Trucks writes
    // its BTS_ numbers. The NACEX agency/shipment composite is the only other
    // shape allowed to keep punctuation; normalization drops NO LIMIT's and
    // MRW's slashes.
    && (/^[A-Z0-9]+(?:_[A-Z0-9]+)?$/.test(normalized) || /^\d{4}\/\d{8}$/.test(normalized));
}

/**
 * Shape gate for a number entered whole or carried by a carrier's link. A number
 * normally holds a digit. Without one it must be unbroken letters, six at least,
 * that a carrier's detection rule claims: a word no carrier uses is not a number,
 * and neither is a short phrase. Any rule may claim up to ten, as GLS issues
 * six-letter Track IDs. More need capitals and a rule that names one carrier, as
 * Shippit's thirteen characters often hold no digit: "psychologists" fits the shape
 * of Bulgarian Posts' numbers.
 */
export function validTrackingNumber(raw: string): boolean {
  const normalized = normalizeTrackingNumber(raw);
  if (!hasTrackingShape(normalized)) return false;
  if (/\d/.test(normalized)) return true;
  const letters = raw.trim();
  if (!/^[A-Za-z]{6,}$/.test(letters)) return false;
  const { confidence } = detectCarrierMatch(normalized);
  return letters.length <= 10 ? confidence !== 'none' : confidence === 'high' && /[A-Z].*[A-Z]/.test(letters);
}

/** The stricter gate for a number pulled out of pasted prose, where a word is not a number. */
export function validTrackingNumberInText(raw: string): boolean {
  const normalized = normalizeTrackingNumber(raw);
  return hasTrackingShape(normalized) && /\d/.test(normalized);
}

// Labels of letters, digits and inner hyphens joined by dots, the last of letters alone: "ab1.email-example.com".
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/**
 * Whether a token is a host name, which is never a tracking number, though a mailing tool's click domain can
 * put one after a tracking word: "clicktracking-ab1.email-example.com".
 */
export function isHostName(token: string): boolean {
  return HOST_NAME.test(token);
}
