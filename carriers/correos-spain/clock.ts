import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { countryCode, countryTimeZone } from '../../core/time/index.js';
import { mainZone } from '../../places/zones.js';

/** Correos's own clock: mainland Spain's. */
export const CORREOS_HOME_ZONE = 'Europe/Madrid';

/**
 * On an item from abroad, Correos lists the origin post's scans at its outward
 * office of exchange (B030000V, and C230000V while the item waits there for its
 * dispatch) and in its customs (B170000V) at that post's wall clock: India
 * Post's own scans have the same minutes on Kolkata time, Japan Post's on Tokyo
 * time and Latvijas Pasts's on Riga time. Correos's own scans, from C010000V on,
 * are on Madrid's clock.
 */
const ORIGIN_CODE = /^(?:B\d|C23)/;

/**
 * Correos's summaries of those scans, for relays that give no code: alone, or
 * as one part of 17TRACK's "PHASE, summary, details". The release from the
 * origin's customs (B180000V) shares its summary with Correos's own customs,
 * so only its details, which name the export at origin, tell it.
 */
const ORIGIN_WORDING = /(?:^|,)\s*(?:en oficina de cambio|en aduana de origen|in the exchange office)\s*(?:,|$)|\bproceso aduanero de exportación en origen\b|\bcustoms export process at origin\b/i;

/**
 * The country of the post that sent an item from abroad, which its S10 code's
 * suffix names; null for Spain's own items and other codes.
 */
function foreignOrigin(number: string): string | null {
  const country = isValidS10TrackingNumber(number) ? countryCode(number.slice(-2)) : null;
  return country && country !== 'ES' ? country : null;
}

/**
 * The clock of a Correos scan of `number`, known by its code or, from a relay,
 * by its wording, when it is the origin post's on an item from abroad: the
 * zone of the country the S10 code's suffix names, the one most of its people
 * live on when it keeps several: the exchange office in Miami has the minutes of
 * USPS's own scan there on Eastern time. Undefined for any other scan, which is
 * on Madrid's clock.
 */
export function correosOriginZone(number: string, scan: { code: string } | { wording: string }): string | null | undefined {
  const origin = 'code' in scan ? ORIGIN_CODE.test(scan.code) : ORIGIN_WORDING.test(scan.wording);
  const country = origin ? foreignOrigin(number) : null;
  return country ? mainZone(country) : undefined;
}

/**
 * The country of the unit abroad a scan names (`codired`): an office of exchange by its six-character code, which opens
 * with its country (`FRROIC`), or a British delivery office by its postcode. Null for Spain's units and for another
 * post's own office numbers, which name none.
 */
export function correosUnitCountry(unit: unknown): string | null {
  const code = typeof unit === 'string' ? unit.trim().toUpperCase() : '';
  if (/^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/.test(code)) return 'GB';
  const country = /^[A-Z]{5}[A-Z\d]$/.test(code) ? countryCode(code.slice(0, 2)) : null;
  return country && country !== 'ES' && country !== 'ZZ' ? country : null;
}

/**
 * The clock of the destination post's scans on an item Spain sent to `destination`: they carry that post's wall clock,
 * as Royal Mail's own scans have the same minutes on London time. Undefined when the destination is unknown or keeps
 * several clocks: the scans stay on Madrid's, the last guess.
 */
export function correosDestinationZone(destination: string | null): string | undefined {
  return (destination && countryTimeZone(destination)) || undefined;
}
