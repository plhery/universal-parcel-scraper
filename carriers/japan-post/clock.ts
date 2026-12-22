import { countryCode, countryTimeZone } from '../../core/time/index.js';

// Every Japanese prefecture keeps Japan's civil time.
const PREFECTURES = new Set([
  'HOKKAIDO', 'AOMORI', 'IWATE', 'MIYAGI', 'AKITA', 'YAMAGATA', 'FUKUSHIMA', 'IBARAKI', 'TOCHIGI', 'GUNMA',
  'SAITAMA', 'CHIBA', 'TOKYO', 'KANAGAWA', 'NIIGATA', 'TOYAMA', 'ISHIKAWA', 'FUKUI', 'YAMANASHI', 'NAGANO',
  'GIFU', 'SHIZUOKA', 'AICHI', 'MIE', 'SHIGA', 'KYOTO', 'OSAKA', 'HYOGO', 'NARA', 'WAKAYAMA', 'TOTTORI',
  'SHIMANE', 'OKAYAMA', 'HIROSHIMA', 'YAMAGUCHI', 'TOKUSHIMA', 'KAGAWA', 'EHIME', 'KOCHI', 'FUKUOKA', 'SAGA',
  'NAGASAKI', 'KUMAMOTO', 'OITA', 'MIYAZAKI', 'KAGOSHIMA', 'OKINAWA',
]);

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

/** The country a row's Prefecture/Country cell names: Japan for a prefecture, null when it names neither. */
export function japanPostCountry(region: string): string | null {
  const name = region.trim().toUpperCase();
  if (PREFECTURES.has(name)) return 'JP';
  return Object.hasOwn(COUNTRY_NAMES, name) ? COUNTRY_NAMES[name]! : countryCode(name);
}

/**
 * The clock of a Japan Post row whose Prefecture/Country cell names a country: the history header labels overseas
 * scans as local time, the clock of the post that scanned. Null keeps the wall clock alone, in a country whose post
 * also delivers on other clocks; undefined when the cell names no country.
 */
export function japanPostCountryZone(region: string, office = ''): string | null | undefined {
  const code = PREFECTURES.has(region.trim().toUpperCase()) ? null : japanPostCountry(region);
  if (!code) return undefined;
  if (!OVERSEAS_CLOCKS.has(code)) return countryTimeZone(code);
  const mainland = Object.hasOwn(MAINLAND_OFFICES, code) ? MAINLAND_OFFICES[code]! : null;
  return mainland?.office.test(office.toUpperCase()) ? mainland.zone : null;
}

/**
 * The clock of a Japan Post row by its Prefecture/Country cell and its office: Tokyo's for a prefecture, else the
 * country's (`japanPostCountryZone`), null for its wall clock alone. Undefined when the cell names neither.
 */
export function japanPostRegionZone(region: string, office = ''): string | null | undefined {
  return PREFECTURES.has(region.trim().toUpperCase()) ? 'Asia/Tokyo' : japanPostCountryZone(region, office);
}
