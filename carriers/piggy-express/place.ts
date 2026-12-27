import { canadaProvinceTimeZone, usStateTimeZone } from '../../core/time/zones.js';

const POSTCODE = /^(?:\d{5}(?:-\d{4})?|[A-Z]\d[A-Z] ?\d[A-Z]\d)$/i;

/**
 * Piggy Express writes a scan's place from the state down: "TX,SAMPLE CITY,00000", "DE", or the town alone. It reads
 * "SAMPLE CITY, TX, US" here. The country is told, since DE alone would be Germany, and the postcode is left out: from the
 * courier's receipt on it is the recipient's, to the block. 17TRACK copies the places as they are.
 */
export function piggyPlace(raw: string): string {
  const parts = raw.split(',').map((part) => part.trim()).filter((part) => part && !POSTCODE.test(part));
  const [state = '', ...town] = parts;
  const country = usStateTimeZone(state) ? 'US' : canadaProvinceTimeZone(state) ? 'Canada' : '';
  return (/^[A-Z]{2}$/.test(state) && country ? [...town, state, country] : parts).join(', ');
}
