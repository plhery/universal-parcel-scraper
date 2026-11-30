import { hasGs1CheckDigit } from './numericChecksums.js';
import { isValidAustraliaPostArticleId } from './prefixedChecksums.js';

/**
 * An Australia Post label's linear barcode: the GS1 identifier (01) and a
 * GTIN under Australia Post's company prefix, then (91) and the article ID,
 * which is what Australia Post's tracker knows. The label metadata of its
 * Shipping and Tracking API gives `0199312650999998912JD020603601000931508`
 * as the barcode of article `2JD020603601000931508`:
 * https://developers.auspost.com.au/content/apis/shipping-and-tracking/info/api-resources/generate-label-metadata.html
 * Both check digits must hold, the GTIN's and the article ID's.
 */
const LABEL_BARCODE = /^01(99312650\d{6})91((?:\d{2})?[A-Z0-9]{3}\d{9}000\d{6}|99[A-Z0-9]{3}\d{9}00\d{7})$/;

/** The article ID a whole Australia Post label barcode carries, normalized, or null. */
export function australiaPostBarcodeArticleId(value: string): string | null {
  const parts = LABEL_BARCODE.exec(value);
  return parts && hasGs1CheckDigit(parts[1]!) && isValidAustraliaPostArticleId(parts[2]!) ? parts[2]! : null;
}
