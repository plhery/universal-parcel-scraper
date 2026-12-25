/**
 * Colissimo ID13 check digit and label barcode.
 *
 * What it is: the key Colissimo prints as the 13th character of its parcel
 * numbers, used by the `"colissimo"` detection rule, and the parcel number
 * inside the barcode of a Colissimo label.
 * What it is not: no carrier lookup and no provider I/O. The caller passes an
 * already-normalized number; anything else fails the shape test.
 */
import { checkCharacter } from './dpd.js';
import { hasGs1CheckDigit } from './numericChecksums.js';

/**
 * A two-character product code, ten digits and their GS1 mod 10 key; the
 * product code is not part of the check (Colissimo's GeoLabel national
 * format, section 2.3).
 */
export function isValidColissimoParcelNumber(value: string): boolean {
  return /^[0-9A-Z]{2}\d{11}$/.test(value) && hasGs1CheckDigit(value.slice(2));
}

/**
 * The barcode of a Colissimo label (GeoLabel national format, section 2.2,
 * https://www.colissimo.entreprise.laposte.fr/sites/default/files/2021-03/note-format-GeoLabel-national_2.1_ELA.pdf):
 * `%`, the postcode on seven places, 11, the parcel number without its key, a service code and the
 * destination's numeric country code. The label prints it in characters with DPD's check character
 * after it and without the `%`.
 */
const LABEL_BARCODE = /^(%?)(00\d{5}11([1-9][A-Z]\d{10})\d{6})([0-9A-Z]?)$/;

/** The parcel number a whole Colissimo label barcode carries, with its key worked out (section 2.3), or null. */
export function colissimoBarcodeParcelNumber(value: string): string | null {
  const match = LABEL_BARCODE.exec(value);
  if (!match) return null;
  const [, tag, characters, parcel, check] = match;
  if (check ? check !== checkCharacter(characters!) : !tag) return null;
  return [...'0123456789'].map((key) => `${parcel}${key}`).find(isValidColissimoParcelNumber)!;
}
