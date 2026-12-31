import { airportTimeZone } from './index.js';
import { keepsZone } from './zones.js';

/**
 * The zone of a UPU office of exchange in a country of several clocks, by the airport its code names after the
 * country's: "USLAXA" is in Los Angeles. `postalOfficeZone` reads those of a country of one clock.
 */
export function exchangeOfficeZone(office: string): string | null {
  const [, country, airport] = /^([A-Z]{2})([A-Z]{3})[A-Z0-9]$/.exec(office) ?? [];
  const zone = airport ? airportTimeZone(airport) : null;
  return zone && keepsZone(country!, zone) ? zone : null;
}
