/**
 * A house number as a delivery address writes it: one to five digits, then an optional letter or
 * two (12a, 12 A) and an optional second number after a hyphen or slash (12-14, 7/1, 3a-3c).
 * Ten characters at most once spaces are single.
 */
const HOUSE_NUMBER = /^(?=.{1,10}$)\d{1,5}(?: ?[A-Za-z]{1,2})?(?: ?[-/] ?\d{1,5}(?: ?[A-Za-z]{1,2})?)?$/;

/**
 * A typed house number as it is checked and sent: trimmed, with single spaces, its letters as
 * typed. Null for anything that is not a house number. Like phone digits it is private: callers
 * never repeat it in a message.
 */
export function houseNumberText(value: string): string | null {
  const text = value.trim().replace(/\s+/g, ' ');
  return HOUSE_NUMBER.test(text) ? text : null;
}
