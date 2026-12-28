/**
 * A number, and a text that holds one, as the number rules expect them.
 *
 * What it is: what a copy, a phone's keyboard or a mail program adds around and inside a number, taken away.
 * What it is not: no change to a word or a line break.
 */

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
// The letters and digits a Japanese or Chinese keyboard writes full width.
const FULL_WIDTH = /[０-９Ａ-Ｚａ-ｚ]/g;
// The long-vowel mark, on the same key as a Japanese keyboard's hyphen.
const LONG_VOWEL = /(?<=\d)ー(?=\d)/g;
const NOT_LINE_SPACE = /[^\S\t\n\v\f\r\u2028\u2029]/g;
// Marks no reader sees, a zero-width space above all, where a page lets a line break. A soft hyphen is inside a word.
const MARKS = String.raw`(?:(?!\u00ad)\p{Cf})+`;
// Between two groups of a number that has not had ten characters yet: "1Z99<mark>9AA1<mark>0123".
const MARKS_IN_NUMBER = new RegExp(String.raw`(?<=\d[A-Z]{0,3}|\b[A-Z]{1,4})(?<![A-Z\d]{10})${MARKS}(?=[A-Z]{0,3}\d)`, 'gu');
const MARKS_BETWEEN = new RegExp(String.raw`(?<=[\p{L}\d])${MARKS}(?=[\p{L}\d])`, 'gu');
// A no-break hyphen and its like. A longer one is a sentence's dash as well.
const HYPHEN = /(?<=[\p{L}\d])[\u2010\u2011\ufe63\uff0d](?=[\p{L}\d])/gu;
const DASH_BEFORE_DIGIT = /(?<=[\p{L}\d])[\u2012-\u2015\u2212\ufe58](?=\d)/gu;

const narrow = (text: string) => text
  .replace(FULL_WIDTH, (wide) => String.fromCharCode(wide.charCodeAt(0) - 0xfee0))
  .replace(LONG_VOWEL, '-')
  .replace(/\p{Cf}/gu, '')
  .replace(NOT_LINE_SPACE, ' ');

/**
 * A number without the marks no reader sees (a zero-width space, the direction marks a phone copies with it, a soft
 * hyphen), with plain spaces and hyphens, and with plain letters and digits: "１２３４－５６７８" reads "1234-5678".
 */
export function plainNumber(number: string): string {
  return PRINTABLE_ASCII.test(number) ? number : narrow(number).replace(/[\p{Pd}\u2212]/gu, '-');
}

/**
 * A text as `plainNumber` reads a number, but for what can part a number from the next word: an unseen mark is a
 * space there ("1Z999AA10123456784<mark>Delivered"), and a long dash stays ("1234567891—keep it").
 */
export function plainText(text: string): string {
  if (PRINTABLE_ASCII.test(text)) return text;
  return narrow(text.replace(MARKS_IN_NUMBER, '').replace(MARKS_BETWEEN, ' ')).replace(HYPHEN, '-');
}

/**
 * The two readings of a text whose long dash stands before a digit, undefined without one: the dash parts two things as
 * a line's end does, in "123456789012–24.12.2026", or it is a number's hyphen, as in "810–12345675".
 */
export function dashReadings(text: string): { parted: string; joined: string } | undefined {
  const joined = PRINTABLE_ASCII.test(text) ? text : text.replace(DASH_BEFORE_DIGIT, '-');
  return joined === text ? undefined : { parted: text.replace(DASH_BEFORE_DIGIT, '\n'), joined };
}
