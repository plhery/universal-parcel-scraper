/** Argentina's clock, which its post's own history is on. */
export const ARGENTINA_ZONE = 'America/Argentina/Buenos_Aires';

// Before, a scan could come on Argentina's clock as well, another of the same item on UTC.
const ON_UTC_SINCE = '2026-09';

/**
 * The clock of a scan Argentina's post writes in the posts' shared record of an item from abroad, which its own tracker
 * marks "(Inb)" and the origin post's and Ship24 copy: UTC, though none of them says so. An item's customs data and
 * release stand there three hours after the same steps of its national history, and read on UTC at the same minute.
 * Null for a scan from before September 2026: nothing says which clock it is on.
 */
export function argentinaInwardZone(wall: string): 'UTC' | null {
  return wall >= ON_UTC_SINCE ? 'UTC' : null;
}

/** An Argentine office as Ship24 copies it from that record: "BUE AVION", an office of exchange, or a code, "ARSTD1". */
export const ARGENTINE_OFFICE = /^(?:(?:BUE|BUENOS AIRES) (?:AVION|EMS|RETURN|SAL)|AR(?:BUE|EZE|STD)[A-Z0-9])$/i;
