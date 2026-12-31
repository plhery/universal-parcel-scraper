import type { CarrierId } from '../../generated/catalog.js';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { CHECKSUMS } from './checksums.js';
import { normalizeTrackingNumber } from './normalize.js';
import { ruleFits } from './rules.js';

/**
 * Bank accounts typed as tracking numbers: an IBAN, by its country's own
 * length and layout and its check digits. It is private and no parcel's, so
 * lookups refuse it and recognition asks no carrier about it.
 * What it is not: no account number without its IBAN letters and check
 * digits, and no format a carrier prints. A number a carrier's rule accepts
 * is that carrier's: a Belgian IBAN is sixteen hexadecimal characters, as
 * Royal Mail's references are, and so passes for one of those.
 */

// What follows the country and the two check digits, in the notation of SWIFT's IBAN registry: digits (n), capitals (a),
// either (c). French overseas accounts open with FR, Åland's with FI.
const LAYOUTS: Readonly<Record<string, string>> = {
  AD: '8n12c', AE: '19n', AL: '8n16c', AT: '16n', AZ: '4a20c', BA: '16n', BE: '12n', BG: '4a6n8c', BH: '4a14c',
  BI: '23n', BR: '8c15n2c', BY: '4c4n16c', CH: '5n12c', CR: '18n', CY: '8n16c', CZ: '20n', DE: '18n', DJ: '23n',
  DK: '14n', DO: '4c20n', EE: '16n', EG: '25n', ES: '20n', FI: '14n', FK: '2a12n', FO: '14n', FR: '10n11c2n',
  GB: '4a14n', GE: '2a16n', GI: '4a15c', GL: '14n', GR: '7n16c', GT: '24c', HN: '4a20c', HR: '17n', HU: '24n',
  IE: '4a14n', IL: '19n', IQ: '4a15n', IS: '22n', IT: '1a10n12c', JO: '4a4n18c', KW: '4a22c', KZ: '3n13c',
  LB: '4n20c', LC: '4a24c', LI: '5n12c', LT: '16n', LU: '3n13c', LV: '4a13c', LY: '21n', MC: '10n11c2n',
  MD: '20c', ME: '18n', MK: '3n10c2n', MN: '16n', MR: '23n', MT: '4a5n18c', MU: '4a19n3a', NI: '4a20n',
  NL: '4a10n', NO: '11n', OM: '3n16c', PK: '4a16c', PL: '24n', PS: '4a21c', PT: '21n', QA: '4a21c', RO: '4a16c',
  RS: '18n', RU: '14n15c', SA: '2n18c', SC: '4a20n3a', SD: '14n', SE: '20n', SI: '15n', SK: '20n',
  SM: '1a10n12c', SO: '19n', ST: '21n', SV: '4a20n', TL: '19n', TN: '20n', TR: '6n16c', UA: '6n19c', VA: '18n',
  VG: '4a16n', XK: '16n', YE: '4a4n18c',
};
const CHARACTERS: Readonly<Record<string, string>> = { n: '\\d', a: '[A-Z]', c: '[A-Z\\d]' };
const ACCOUNTS: Readonly<Record<string, RegExp>> = Object.fromEntries(Object.entries(LAYOUTS).map(([country, layout]) =>
  [country, new RegExp(`^${country}\\d{2}${layout.replace(/(\d+)([nac])/g, (_, length: string, kind: string) => `${CHARACTERS[kind]}{${length}}`)}$`)]));

/** ISO 13616: the first four characters moved to the end and letters counted from A = 10, the number leaves 1 divided by 97. */
function passesCheck(iban: string): boolean {
  let rest = 0;
  for (const character of iban.slice(4) + iban.slice(0, 4)) {
    const value = parseInt(character, 36);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return rest === 1;
}

/**
 * Whether the number is an IBAN: a country's exact length and layout with
 * valid check digits, spaces and dashes aside. False for a number a rule of
 * any carrier accepts.
 */
export function isBankAccountNumber(raw: string): boolean {
  const number = normalizeTrackingNumber(raw);
  if (!ACCOUNTS[number.slice(0, 2)]?.test(number) || !passesCheck(number)) return false;
  const printed = raw.trim().toUpperCase();
  return !(Object.keys(CARRIER_DEFINITIONS) as CarrierId[]).some((carrier) => CARRIER_DEFINITIONS[carrier].detectionRules
    .some((rule) => ruleFits(rule, number, printed) && (!rule.checksum || CHECKSUMS[rule.checksum](number))));
}
