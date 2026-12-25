import { countryCode } from '../../core/time/index.js';

const CHINESE_REGIONS = new Intl.DisplayNames(['zh-Hans'], { type: 'region' });
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'QO', 'UN', 'ZZ']);
// Current ISO regions by their Simplified Chinese name, plus the short forms
// carriers write.
const COUNTRY_BY_NAME: ReadonlyMap<string, string> = new Map([
  ...Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)))
    .filter((code) => countryCode(code) === code && !NOT_COUNTRIES.has(code) && !code.startsWith('X'))
    .map((code) => [CHINESE_REGIONS.of(code) ?? code, code] as const)
    .filter(([name, code]) => name !== code),
  ['香港', 'HK'], ['中国香港', 'HK'], ['澳门', 'MO'], ['中国澳门', 'MO'], ['中国台湾', 'TW'],
  ['阿联酋', 'AE'], ['沙特', 'SA'],
]);

/** The ISO code of a country named in Simplified Chinese ("德国" is DE), or of one `countryCode` reads; null otherwise. */
export function chineseCountryCode(name: string): string | null {
  return COUNTRY_BY_NAME.get(name.trim()) ?? countryCode(name);
}
