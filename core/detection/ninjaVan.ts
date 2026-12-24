export type NinjaVanCountry = 'sg' | 'my' | 'id' | 'ph' | 'th' | 'vn';

/** Country-bearing catalog families; custom shipper IDs do not identify a route. The country names the lookup's network, not the destination. */
export function ninjaVanCountry(number: string): NinjaVanCountry | undefined {
  if (/^NJVTT\d{11}$/.test(number)) return 'id';
  // Marketplace parcels in Malaysia: the shipper's prefix, the country and a nineteen-digit id, or AliExpress's prefix
  // on the plain family's series letter and nine digits.
  if (/^(?:(?:LW|NJV|SED)MY\d{19}|AEMYA\d{9})$/.test(number)) return 'my';
  const match = /^(?:NL(SG|MY|ID|PH|TH|VN)[A-Z]{1,2}\d{8,10}|NV(SG|MY|ID|PH|TH|VN)(?!STAMP[A-Z0-9]{9}$)[A-Z0-9]{8,20})$/.exec(number);
  return match ? (match[1] ?? match[2])!.toLowerCase() as NinjaVanCountry : undefined;
}
