import { isFanCourierInternationalNumber } from './fanCourierInternational.js';

/**
 * Domestic references printed below Royal Mail's 2D barcodes. The 21-character
 * form is two hexadecimal characters, seven digits and twelve hexadecimal
 * characters; outside the common 32 prefix it needs a letter, since 21 digits
 * are also another carrier's numbers. The 16-character form is hexadecimal,
 * and so are the 11 characters of the short one, which Royal Mail's own page
 * tells from its other numbers by that length; without a letter they are as
 * likely a British phone number.
 * Sixteen digits, an F and four digits are FAN Courier International's, but
 * for those starting 32, which are more often Royal Mail's.
 */
export function isRoyalMailDomesticReference(number: string): boolean {
  return /^(?:32\d{11}[A-F0-9]{8}|(?=[A-F0-9]*[A-F])[A-F0-9]{2}\d{7}[A-F0-9]{12}|(?=[A-F0-9]*[A-F])(?=[A-F0-9]*\d)(?:[A-F0-9]{16}|[A-F0-9]{11}))$/.test(number)
    && (number.startsWith('32') || !isFanCourierInternationalNumber(number));
}
