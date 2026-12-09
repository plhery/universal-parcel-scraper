/**
 * A postal item's number typed without its last two letters, the issuing country.
 *
 * What it is: two letters and nine digits whose ninth is the S10 check digit of the eight
 * before it, completed with the caller's country and kept only when detection then names
 * that country's post with high confidence. Readers drop the country of an item posted in
 * their own country, which is where its post's tracker holds it.
 * What it is not: a rewrite of the number. An item from abroad ends in another country's
 * letters, so the completed number is a proposal the reader accepts, and its post is asked
 * about it before it is offered.
 */
import { detectCarrierMatch } from './detect.js';
import { normalizeTrackingNumber } from './normalize.js';
import { hasS10CheckDigit } from './s10CheckDigit.js';

export interface CountryCompletedNumber {
  /** The number with the country's two letters after it. */
  number: string;
  /** The post detection names for the completed number. */
  carrier: string;
}

/** The S10 number the reader's country completes, with its post; null when the number or the country does not fit. */
export function countryCompletedNumber(raw: string, countryHint?: string | null): CountryCompletedNumber | null {
  const value = normalizeTrackingNumber(raw);
  const country = countryHint?.trim().toUpperCase() ?? '';
  if (!/^[A-Z]{2}\d{9}$/.test(value) || !/^[A-Z]{2}$/.test(country) || !hasS10CheckDigit(value.slice(2))) return null;
  const number = `${value}${country}`;
  const detected = detectCarrierMatch(number);
  return detected.carrier !== 'unknown' && detected.confidence === 'high' ? { number, carrier: detected.carrier } : null;
}
