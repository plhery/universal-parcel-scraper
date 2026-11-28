import { DateTime } from 'luxon';
import { explicitOffsetTime } from '../../core/time/index.js';

/**
 * J&T Express Germany's rows in German, as the trackers of lines into Germany copy them once it is their
 * destination courier: its scans opening with the district in 【】, its round, its delivery and its record of
 * the order's data.
 */
const COPIED_ROW = /^【[^】]*】.*\b(?:Sendung|Paket)\b|^Die Sendung von 【[^】]*】 in 【[^】]*】 ist unterwegs zur Zustellung\b|^Ihr Paket wurde erfolgreich zugestellt\b|^Die Auftragsdaten für diese Sendung wurden elektronisch an J&T Express übermittelt\b/u;

/** Whether a row a line's tracker shows is J&T Express Germany's, copied in German. */
export const isJAndTGermanyCopy = (description: string): boolean => COPIED_ROW.test(description);

/**
 * The offset of those copies' wall clocks: an hour behind UTC, which gives the instant J&T Express Germany's
 * own tracker gives the same scan, to the second. Read on Berlin's clock, they would come two hours early.
 */
export const J_AND_T_GERMANY_COPY_OFFSET = '-01:00';

/**
 * A copy's time: its wall clock at the offset it states, or at the copies' offset, which gives the instant, shown on
 * Berlin's clock. Neither that wall clock nor that offset is Germany's; J&T Express Germany's sites are in Germany,
 * so its scans show their sites' clock at the instant its own tracker gives. Undefined for a clock it cannot read.
 */
export function jAndTGermanyCopyTime(local: string, offset: string = J_AND_T_GERMANY_COPY_OFFSET): string | undefined {
  const stated = explicitOffsetTime(`${local}${offset}`);
  return stated ? DateTime.fromISO(stated.iso, { setZone: true }).setZone('Europe/Berlin').toISO({ suppressMilliseconds: true }) ?? undefined : undefined;
}
