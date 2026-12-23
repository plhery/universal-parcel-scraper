/**
 * Slips in the letters of a waybill whose letters are all one carrier's own.
 *
 * What it is: the forwarders whose waybills open with a code only they use and close with fixed
 * letters, and the reading of such a waybill typed with a slip in those letters, or with its code typed
 * twice, its digits all there. The carriers' trackers know the number only with its letters right.
 * What it is not: no digit is added, left out or changed, and no carrier is looked up. A slip is read
 * only where no carrier's rule takes the number as typed, which letterSlips.test.ts checks against the catalog.
 */

/** A waybill's layout: the forwarder's code, the letters naming the line after it, the digits and the closing letters. */
interface Layout {
  readonly code: string;
  readonly line?: number;
  readonly digits: number;
  readonly tail: string;
  /** Only slips in the closing letters are read: DHHL is a letter off DHL, another carrier's name. */
  readonly tailOnly?: true;
}

export const LETTER_LAYOUTS: readonly Layout[] = [
  { code: 'SWECN', digits: 12, tail: 'YQ' }, // Shouwu
  { code: 'GZXH', digits: 10, tail: 'YQ' }, // Xinghe Freight
  { code: 'SYD', digits: 10, tail: 'YQ' }, // Yusuda
  { code: 'JSE', line: 2, digits: 10, tail: 'YQ' }, // JS Express
  { code: 'JXC', line: 2, digits: 10, tail: 'YQ' }, // Juxi Express
  { code: 'HHW', line: 2, digits: 10, tail: 'YQ' }, // HuaHan
  { code: 'TYZR', line: 1, digits: 10, tail: 'YQ' }, // TopYou
  { code: 'JRT', digits: 10, tail: 'MM' }, // JRT
  { code: 'AMTS', digits: 9, tail: 'FS' }, // Meiteshun Logistics
  { code: 'HYYT', digits: 12, tail: 'GZ' }, // Huaya Express
  { code: 'DHHL', digits: 8, tail: 'CN', tailOnly: true }, // StarinTlship
  { code: 'SXW', digits: 12, tail: '' }, // SXW Express
];

/** Closing letters naming where the parcel leaves from (China, Guangzhou): another letter can name another place. */
const PLACE_TAILS = new Set(['CN', 'GZ']);
/** The shortest code whose own slips are read: fewer letters say too little once one has moved. */
const SHORTEST_CODE = 4;

/** `typed` is `right` with two neighbouring letters swapped, one left out or one too many. */
function movedLetter(typed: string, right: string): boolean {
  if (typed.length === right.length) {
    const at = [...right].findIndex((letter, index) => letter !== typed[index]);
    return at >= 0 && `${right.slice(0, at)}${right[at + 1] ?? ''}${right[at]}${right.slice(at + 2)}` === typed;
  }
  const [short, long] = typed.length < right.length ? [typed, right] : [right, typed];
  return long.length === short.length + 1 && [...long].some((_, index) => long.slice(0, index) + long.slice(index + 1) === short);
}

/** A letter moved in the closing letters, or their last one typed as another. An O or an I right after the digits can be one more digit. */
const slippedTail = (typed: string, tail: string): boolean => typed !== '' && typed !== tail && !/^[OI]/.test(typed)
  && (movedLetter(typed, tail) || (!PLACE_TAILS.has(tail) && typed.length === tail.length && typed.slice(0, -1) === tail.slice(0, -1)));

/** A letter moved in the code. A wrong one can name another forwarder, and an O or an I right before the digits can be one more digit. */
const slippedCode = (typed: string, { code, line, tailOnly }: Layout): boolean => !line && !tailOnly
  && code.length >= SHORTEST_CODE && !/[OI]$/.test(typed) && movedLetter(typed, code);

/** The waybill with its letters put right, when it is one of these layouts with one slip in its code or in its closing letters. */
export function withLettersRight(number: string): string | undefined {
  const [, start, digits, end] = /^([A-Z]{3,6})(\d{8,12})([A-Z]{0,3})$/.exec(number) ?? [];
  if (!start || !digits || end === undefined) return undefined;
  for (const layout of LETTER_LAYOUTS) {
    if (digits.length !== layout.digits) continue;
    const whole = start.startsWith(layout.code) && start.length === layout.code.length + (layout.line ?? 0);
    if (whole ? slippedTail(end, layout.tail) : end === layout.tail && slippedCode(start, layout)) {
      return `${whole ? start : layout.code}${digits}${layout.tail}`;
    }
  }
  return undefined;
}

/** 4PX's own numbers, whose code holds a digit: only the code typed twice is read here. */
const FOUR_PX: Layout = { code: '4PX', digits: 13, tail: 'CN' };

/** The waybill behind its code typed once more, as when it is pasted after a code already typed: GZXHGZXH, 4PX4PX. */
export function withCodeOnce(number: string): string | undefined {
  for (const { code, line = 0, digits, tail } of [...LETTER_LAYOUTS, FOUR_PX]) {
    if (!number.startsWith(code + code)) continue;
    if (new RegExp(`^[A-Z]{${line}}\\d{${digits}}${tail}$`).test(number.slice(2 * code.length))) return number.slice(code.length);
  }
  return undefined;
}
