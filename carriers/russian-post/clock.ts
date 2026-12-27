/**
 * The clocks of the Russian regions away from Moscow's, by the first three digits of their offices' postcodes. Russian
 * Post states an offset beside each office of its own: +05:00 at Chelyabinsk's 454, +10:00 at Vladivostok's 690.
 */
const REGION_ZONES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^23[6-8]/, 'Europe/Kaliningrad'],
  [/^(?:41[0-6]|42[67]|43[23]|44[3-6])/, 'Europe/Samara'],
  [/^(?:45[0-7]|46[0-2]|61[4-9]|62[0-9]|64[01])/, 'Asia/Yekaterinburg'],
  [/^64[4-6]/, 'Asia/Omsk'],
  [/^(?:63[0-6]|64[789]|65[0-9]|66[0-378])/, 'Asia/Krasnoyarsk'],
  [/^(?:66[4-69]|67[01])/, 'Asia/Irkutsk'],
  [/^67[2-8]/, 'Asia/Yakutsk'],
  [/^(?:679|68[0-2]|69[0-2])/, 'Asia/Vladivostok'],
  [/^(?:68[56]|69[34])/, 'Asia/Magadan'],
  [/^68[3489]/, 'Asia/Kamchatka'],
];

/** The clock of a Russian post office by its postcode, six digits; null for anything else. */
export function russianPostcodeZone(postcode: string): string | null {
  if (!/^[1-6]\d{5}$/.test(postcode)) return null;
  return REGION_ZONES.find(([region]) => region.test(postcode))?.[1] ?? 'Europe/Moscow';
}
