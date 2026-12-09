import { countryCode, countryTimeZone } from '../../core/time/index.js';

// Country names the portal prints that `countryCode` does not read.
const COUNTRY_NAMES: Readonly<Record<string, string>> = {
  'KOREA REP': 'KR', 'HONG KONG': 'HK', 'REPUBLIC OF SERBIA': 'RS',
};
// These posts also deliver on other clocks under the same country name: Spain
// and Portugal on their islands, France in the overseas departments Japan
// Post's France covers. A delivery scan names no office, only the country.
const OVERSEAS_CLOCKS = new Set(['ES', 'FR', 'PT']);
// Offices of exchange on the mainland of those countries, by the name the UPU
// code list gives them: Correos' Madrid airport office is `MADRID AP`.
const MAINLAND_OFFICES: Readonly<Record<string, { office: RegExp; zone: string }>> = {
  ES: { office: /^MADRID(?: |$)/, zone: 'Europe/Madrid' },
};

/**
 * The clock of a Japan Post row whose Prefecture/Country cell names a country: the history header labels overseas
 * scans as local time, the clock of the post that scanned. Null keeps the wall clock alone, in a country whose post
 * also delivers on other clocks; undefined when the cell names no country.
 */
export function japanPostCountryZone(region: string, office = ''): string | null | undefined {
  const name = region.trim().toUpperCase();
  const code = Object.hasOwn(COUNTRY_NAMES, name) ? COUNTRY_NAMES[name]! : countryCode(name);
  if (!code) return undefined;
  if (!OVERSEAS_CLOCKS.has(code)) return countryTimeZone(code);
  const mainland = Object.hasOwn(MAINLAND_OFFICES, code) ? MAINLAND_OFFICES[code]! : null;
  return mainland?.office.test(office.toUpperCase()) ? mainland.zone : null;
}
