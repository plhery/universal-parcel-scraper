/**
 * Text as a number's rules expect it.
 *
 * What it is: what a copy, a phone's keyboard or a mail program adds around and inside a number, taken away.
 * What it is not: no change to a word or a line break.
 */

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * A text without the marks no reader sees (a zero-width space, the direction marks a phone copies with a number, a soft
 * hyphen), with a plain hyphen where a no-break or longer one stands between two letters or digits, plain spaces, and
 * the letters and digits a Japanese or Chinese keyboard writes full width: "１２３４－５６７８" reads "1234-5678".
 */
export function plainText(text: string): string {
  if (PRINTABLE_ASCII.test(text)) return text;
  return text
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (wide) => String.fromCharCode(wide.charCodeAt(0) - 0xfee0))
    .replace(/\p{Cf}/gu, '')
    .replace(/[^\S\t\n\v\f\r\u2028\u2029]/g, ' ')
    .replace(/(?<=[\p{L}\d])[\p{Pd}\u2212](?=[\p{L}\d])/gu, '-')
    // The long-vowel mark, on the same key as a Japanese keyboard's hyphen.
    .replace(/(?<=\d)ー(?=\d)/g, '-');
}
