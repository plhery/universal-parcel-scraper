import { COUNTRY_CODES } from '../../places/alpha3.js';
import { hasS10CheckDigit } from './s10CheckDigit.js';

/**
 * Slips of the hand in a postal item's number: two letters, nine digits and the issuing country.
 *
 * What it is: the reading of such a number typed with one of its digits twice in a row (ten digits), or with
 * its country's second letter typed as the digit it looks like (I1 for IL, N0 for NO). The posts' trackers know
 * the number only as printed.
 * What it is not: no digit is guessed. One reading alone must hold the S10 check digit and end in a country's
 * code. Whether a carrier issues the number as typed, as THHY does AT, ten digits and TH, is not read here:
 * normalize.ts leaves such a number alone (`carriersOwn`).
 */

const COUNTRIES: ReadonlySet<string> = new Set(COUNTRY_CODES.values());
/** The first letters the UPU gives postal items. Forwarders open their own two letters and ten digits with others; Correios uses the whole alphabet. */
const POSTAL = /^(?:[ACELRUV][A-Z]|[A-Z]{2}(?=\d+BR$))/;
const LOOKALIKES: Readonly<Record<string, readonly string[]>> = { 0: ['O'], 1: ['I', 'L'] };

const only = (readings: Iterable<string>): string | undefined => {
  const [one, ...more] = new Set(readings);
  return more.length ? undefined : one;
};

/** The number as printed, or undefined when it holds no such slip or more than one reading fits. */
export function withoutSlip(number: string): string | undefined {
  const [, service, digits, country] = /^([A-Z]{2})(\d{9,10})([A-Z][A-Z\d])$/.exec(number) ?? [];
  if (!service || !digits || !country || !POSTAL.test(number)) return undefined;
  if (digits.length === 10) {
    if (!COUNTRIES.has(country)) return undefined;
    const once = only([...digits].flatMap((digit, at) => (digit === digits[at + 1] ? [digits.slice(0, at) + digits.slice(at + 1)] : []))
      .filter(hasS10CheckDigit));
    return once && `${service}${once}${country}`;
  }
  if (!hasS10CheckDigit(digits)) return undefined;
  const read = only((LOOKALIKES[country[1]!] ?? []).map((letter) => country[0]! + letter).filter((code) => COUNTRIES.has(code)));
  return read && `${service}${digits}${read}`;
}
