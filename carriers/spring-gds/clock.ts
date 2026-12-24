import { countryCode, countryTimeZone } from '../../core/time/index.js';

/** PostNL's customs stamps, which its own feed dates to the fraction of a second and ends with "Z" (adapter.ts). */
const POSTNL_CUSTOMS_STAMP = /^(?:pre-declaration of the item has been received|item is cleared|duties and taxes confirmed) by customs$/i;

/**
 * The two customs stamps whose digits are Amsterdam's since August 2026, whatever the "Z": the pre-declaration's receipt
 * and the duties' confirmation. The confirmation came five minutes after the clearance in July, two hours and five
 * minutes after it in August and an hour after it in winter, on every item, and replies gave both before the instant
 * the "Z" makes of them. The clearance keeps real UTC.
 */
const POSTNL_LOCAL_CUSTOMS_STAMP = /^(?:pre-declaration of the item has been received|duties and taxes confirmed) by customs$/i;
const LOCAL_CUSTOMS_SINCE = '2026-08-03';

/**
 * The clock of a customs stamp of PostNL's, by its words and its digits, or null for any other scan. Universal providers
 * that copy these stamps give PostNL's digits.
 */
export function postnlCustomsZone(words: string, digits: unknown): 'UTC' | 'Europe/Amsterdam' | null {
  const wording = words.trim();
  if (!POSTNL_CUSTOMS_STAMP.test(wording)) return null;
  return POSTNL_LOCAL_CUSTOMS_STAMP.test(wording) && typeof digits === 'string' && digits.slice(0, 10) >= LOCAL_CUSTOMS_SINCE
    ? 'Europe/Amsterdam' : 'UTC';
}

/**
 * PostNL's acceptance and bagging stamps. Its own feed dates them as UTC instants to the fraction of a second when its
 * acceptance centre stamps them, and to the minute on the local clock otherwise. Universal providers drop the fraction
 * and keep the seconds, so a copy with seconds has the UTC digits.
 */
export const POSTNL_ACCEPTANCE_STAMP = /^(?:consignment received at the postnl acceptance centre|item is nested to commercial bag|item is being processed)$/i;

/**
 * PostNL's own records that its feed keeps on UTC when they name no place (`postnlRecordZone`): the label's creation
 * and the processing record. Universal providers that copy them give their UTC digits.
 */
export const POSTNL_UTC_RECORD = /^(?:the shipping label has been created|the item is being processed)[.!]?$/i;

/**
 * The destination post's scans that PostNL's tracker copies: the arrival in the destination country, its customs and the
 * release there (X02 to X04 in its feed), as PostNL words them, and every scan from the arrival to the delivery as PostNL
 * International Mail words the destination post's own events. They keep the destination's wall clock (`observationClock`
 * in adapter.ts), which universal providers that copy them label with Amsterdam's offset: Russian Post's arrival at 14:18
 * Moscow time came at 11:18 UTC, not 13:18.
 */
export const POSTNL_DESTINATION_SCAN = new RegExp('^(?:yes! your shipment has arrived in the destination country'
  + '|arrived in destination country, customs clearance in progress|shipment has been released from customs and forwarded to the addressee'
  + '|the (?:item|consignment) has arrived in the country of destination|the item has been processed in the country of destination'
  + '|the item is (?:at|released by|being processed by) customs|the item is (?:at|on transport to) the local sorting centre'
  + '|the item is at the local delivery office|the item is out for delivery|the item will be scheduled for a new delivery attempt'
  + '|the item is available at the pick-?up ?point|the item has been delivered successfully)[.!]?$', 'i');

/**
 * The zone of the destination's wall clock on PostNL's copies of its scans: Moscow's for Russia, since mail from the
 * Netherlands enters Russia through the Moscow exchange offices, else the country's when it keeps one clock. Null for the
 * Netherlands, a country with several clocks, and Spain and Portugal, whose islands keep other clocks than the mainland.
 */
export function postnlDestinationZone(destination: string | null | undefined): string | null {
  const country = countryCode(destination);
  if (!country || country === 'NL') return null;
  const zone = country === 'RU' ? 'Europe/Moscow' : countryTimeZone(country);
  return zone && !['Europe/Madrid', 'Europe/Lisbon'].includes(zone) ? zone : null;
}
