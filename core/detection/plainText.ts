/**
 * A number, and a text that holds one, as the number rules expect them.
 *
 * What it is: what a copy, a phone's keyboard or a mail program adds around and inside a number, taken away.
 * What it is not: no change to a word or a line break.
 */

import { DATE } from './candidatePatterns.js';

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
// The letters and digits a Japanese or Chinese keyboard writes full width.
const FULL_WIDTH = /[０-９Ａ-Ｚａ-ｚ]/g;
// The long-vowel mark, on the same key as a Japanese keyboard's hyphen.
const LONG_VOWEL = /(?<=\d)ー(?=\d)/g;
const NOT_LINE_SPACE = /[^\S\t\n\v\f\r\u2028\u2029]/g;
// Marks no reader sees, a zero-width space above all, where a page lets a line break. A soft hyphen is inside a word.
const MARKS = String.raw`(?:(?!\u00ad)\p{Cf})+`;
// Between two groups of a number that has not had ten characters yet: "1Z99<mark>9AA1<mark>0123".
const MARKS_IN_NUMBER = new RegExp(String.raw`(?<=\d[A-Z]{0,3}|\b[A-Z]{1,4})(?<!(?:[A-Za-z\d][.-]?){10})${MARKS}(?!${DATE})(?=[A-Z]{0,3}\d)`, 'gu');
const MARKS_BETWEEN = new RegExp(String.raw`(?<=[\p{L}\d])${MARKS}(?=[\p{L}\d])`, 'gu');
// A no-break hyphen and its like. A longer one is a sentence's dash as well.
const HYPHEN = /(?<=[\p{L}\d])[\u2010\u2011\ufe63\uff0d](?=[\p{L}\d])/gu;
const LONG_DASH = /[\u2012-\u2015\u2212\ufe58]/;
const DASH_BEFORE_DIGIT = /(?<=[\p{L}\d])[\u2012-\u2015\u2212\ufe58](?=\d)/gu;
const DASH_BEFORE_DAY = new RegExp(String.raw`(?:(?:(?<=[\p{L}\d])\s+|(?<!\S))\d{1,2})?(?<=[\p{L}\d])[\u2012-\u2015\u2212\ufe58](?=${DATE})[\d.月-]+(?:日|(?!\d))`, 'gu');
const DASH_APART = /\s[\u2012-\u2015\u2212\ufe58]\s/;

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
  return narrow(text.replace(MARKS_BETWEEN, ' ')).replace(HYPHEN, '-');
}

/** The text with the marks inside a number's groups left out, undefined without one: "1Z99<mark>9AA1<mark>0123". */
export function withoutMarksInNumbers(text: string): string | undefined {
  const joined = PRINTABLE_ASCII.test(text) ? text : text.replace(MARKS_IN_NUMBER, '');
  return joined === text ? undefined : joined;
}

/**
 * The two readings of a text whose long dash stands before a digit, undefined without one: the dash parts two things as
 * a line's end does, in "1234567891–2 boxes", or it is a number's hyphen, as in "810–12345675". A day behind a dash is
 * neither, so it is left out: "123456789012–24.12.2026", "24–26.12.2026".
 */
export function dashReadings(text: string): { parted: string; joined: string } | undefined {
  if (PRINTABLE_ASCII.test(text)) return undefined;
  const undated = text.replace(DASH_BEFORE_DAY, '');
  const joined = undated.replace(DASH_BEFORE_DIGIT, '-');
  return joined === text ? undefined : { parted: undated.replace(DASH_BEFORE_DIGIT, '\n'), joined };
}

/** Whether a long dash stands between two spaces, so that it is a sentence's: "1234567891 – 24.12.2026". */
export const holdsDashApart = (text: string): boolean => DASH_APART.test(text);

/** Whether a number holds a long dash. */
export const holdsLongDash = (number: string): boolean => LONG_DASH.test(number);

/**
 * Whether a long dash stands beside the number in the text, so that what is behind the dash can be a part of it. The
 * number may be printed in groups there: "1234 5678 9012–3" for 123456789012.
 */
export function besideDash(text: string, number: string): boolean {
  const characters = [...number.replace(/[\s.-]/g, '')].map((character) => character.replace(/[^\p{L}\d]/u, '\\$&'));
  const printed = new RegExp(characters.join('[\\s.-]*'), 'i').exec(text);
  return printed !== null && (LONG_DASH.test(text.charAt(printed.index - 1)) || LONG_DASH.test(text.charAt(printed.index + printed[0].length)));
}
