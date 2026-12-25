import { calendarDay } from '../time/day.js';

/**
 * DPD parcel number check character and shipment id.
 *
 * What it is: the character DPD prints after the fourteen-digit parcel number on
 * its labels and notification cards, so a typed label reads as fifteen characters,
 * the same character on Chronopost's lettered numbers, and the parcel number inside
 * a DPD shipment id.
 * What it is not: no carrier lookup and no provider I/O. The caller passes an
 * already-normalized number.
 */

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** ISO/IEC 7064 MOD 37,36 over a number's fourteen characters, or a label barcode's twenty-seven. */
export function checkCharacter(characters: string): string {
  let remainder = 36;
  for (const character of characters) {
    remainder += ALPHABET.indexOf(character);
    if (remainder > 36) remainder -= 36;
    remainder *= 2;
    if (remainder > 36) remainder -= 37;
  }
  return ALPHABET[(37 - remainder) % 36]!;
}

/** Fourteen digits followed by their matching check character: what the `"dpd"` detection rules require. */
export function isValidDpdParcelNumber(value: string): boolean {
  return /^\d{14}[0-9A-Z]$/.test(value) && value[14] === checkCharacter(value.slice(0, 14));
}

/**
 * Chronopost's own fifteen characters, printed in the same layout: two letters in the place of a DPD number's first
 * two digits, twelve digits, and the check character over all fourteen.
 */
export function isValidChronopostParcelNumber(value: string): boolean {
  return /^[A-Z]{2}\d{12}[0-9A-Z]$/.test(value) && value[14] === checkCharacter(value.slice(0, 14));
}

/**
 * The fourteen-digit parcel number DPD's tracking takes, from the number alone
 * or followed by its check character. A character that does not match is a typo,
 * not another parcel.
 */
export function dpdParcelNumber(value: string): string | null {
  const match = /^(\d{14})([0-9A-Z])?$/.exec(value);
  if (!match) return null;
  if (match[2] !== undefined && match[2] !== checkCharacter(match[1]!)) return null;
  return match[1]!;
}

/**
 * The parcel number in a DPD shipment id: `MPS`, `EXP` or `B2C`, the parcel's fourteen digits and its shipping day
 * as `yyyyMMdd`, as DPD's shipment service returns it
 * (https://it-integration.dpd.be/knowledgebase/shipment-service-all-products/). DPD's guest service finds a parcel
 * by a `B2C` id and names that parcel number, but not by an `MPS` id: the number the id holds is tracked.
 */
export function dpdShipmentParcel(value: string): string | null {
  const match = /^(?:MPS|EXP|B2C)(\d{14})(20\d{2})(\d{2})(\d{2})$/.exec(value);
  return match && calendarDay(Number(match[2]), Number(match[3]), Number(match[4])) ? match[1]! : null;
}
