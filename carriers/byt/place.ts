import { usStateTimeZone } from '../../core/time/index.js';

// What the warehouse rows give for a place.
const NO_PLACE = /^the carrier$/i;
// USPS's place as BYT relays it, with the offset of the scan's wall clock: "TOWN;ST;00000;-05:00", the town and the
// postcode at times left empty. What stands for the state is not always one: "NA" on the acceptance in China.
export const OFFSET_PLACE = /^;?(?:([^;]{1,80});)?([A-Z]{2});([^;]{0,12});([+-]\d{2}:\d{2})$/;

/**
 * A row's place without the warehouse's placeholder. USPS's place written with its offset reads as its town, its state
 * and the US, or as its town alone where the state's code is not one.
 */
export function bytPlace(location: string): string {
  const place = location.trim();
  if (NO_PLACE.test(place)) return '';
  const written = OFFSET_PLACE.exec(place);
  if (!written) return location;
  const state = usStateTimeZone(written[2]) ? written[2] : undefined;
  return [written[1]?.trim(), ...(state ? [state, 'US'] : [])].filter(Boolean).join(', ');
}
