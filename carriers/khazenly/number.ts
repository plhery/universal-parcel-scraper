import { InvalidInputError } from '../../core/errors/index.js';

// KH, the shop's code and the order's digits, as in KH-ABC-01234567. The service splits the number on its hyphens,
// which the library's normalized form drops: a number without them gets them back, its shop code taken as letters.
const HYPHENATED = /^KH-([A-Z0-9]{1,12})-(\d{4,12})$/;
/** KH, a shop code of letters and the order's digits, without the hyphens between them. */
export const KHAZENLY_LAYOUT = /^KH([A-Z]{1,12})(\d{4,12})$/;

/** A Khazenly order number with its hyphens, upper case. Shared by the adapter's requests and the tracking links. */
export function normalizeKhazenlyNumber(raw: string): string {
  const typed = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  const match = HYPHENATED.exec(typed) ?? KHAZENLY_LAYOUT.exec(typed);
  if (!match) throw new InvalidInputError('Khazenly', 'Khazenly numbers are KH, a shop code and digits, as KH-ABC-01234567');
  return `KH-${match[1]}-${match[2]}`;
}
