/**
 * Slips in the letters of a waybill whose letters are all one carrier's own.
 *
 * What it is: the forwarders whose waybills open with a code only they use and close with fixed
 * letters, and the reading of such a waybill typed with a slip in those letters, or with its code typed
 * twice, its digits all there. The carriers' trackers know the number only with its letters right.
 * What it is not: none of the waybill's digits is added, left out or changed, and no carrier is looked up. A slip is read
 * only where no carrier's rule takes the number as typed, which letterSlips.test.ts checks against the catalog.
 */

/** A waybill's layout: the forwarder's code, the letters naming the line after it, the digits and the closing letters. */
export interface Layout {
  readonly code: string;
  readonly line?: number;
  readonly digits: number;
  readonly tail: string;
  /** Only slips in the closing letters are read: DHHL is a letter off DHL, another carrier's name. */
  readonly tailOnly?: true;
  /** One wrong letter in the code or in either closing letter is read too, since no other forwarder's waybills come near: AMYS, RX for EX. */
  readonly ownTail?: true;
}

export const LETTER_LAYOUTS: readonly Layout[] = [
  { code: 'SWECN', digits: 12, tail: 'YQ' }, // Shouwu
  { code: 'GZXH', digits: 10, tail: 'YQ' }, // Xinghe Freight
  { code: 'SYD', digits: 10, tail: 'YQ' }, // Yusuda
  { code: 'JSE', line: 2, digits: 10, tail: 'YQ' }, // JS Express
  { code: 'JXC', line: 2, digits: 10, tail: 'YQ' }, // Juxi Express
  { code: 'HHW', line: 2, digits: 10, tail: 'YQ' }, // HuaHan
  { code: 'TYZR', line: 1, digits: 10, tail: 'YQ' }, // TopYou
  { code: 'JRT', digits: 10, tail: 'MM', ownTail: true }, // JRT
  { code: 'AMTS', digits: 9, tail: 'FS', ownTail: true }, // Meiteshun Logistics
  { code: 'HYYT', digits: 12, tail: 'GZ' }, // Huaya Express
  { code: 'DHHL', digits: 8, tail: 'CN', tailOnly: true }, // StarinTlship
  { code: 'SXW', digits: 12, tail: '' }, // SXW Express
  { code: 'JFGJ', digits: 9, tail: 'CN' }, // Jifan
  { code: 'LHGJ', digits: 8, tail: 'CD' }, // LinHan
  { code: 'NUDE', digits: 10, tail: 'EX', ownTail: true }, // XYL-Ships
  { code: 'FXLP', digits: 10, tail: 'DH', ownTail: true }, // XYL-Ships
  { code: 'DOFR', digits: 13, tail: 'HD' }, // AliExpress
];

/**
 * Slips the layouts above don't read, whole: the letters as readers typed them, the digits between, and the letters
 * under which the carrier's tracker knows the number. Only letters that are no moved letter away from another
 * carrier's are listed: YD is one off Yusuda's SYD, but YDH's too. Digits with no closing letter can be a shop's
 * order number.
 */
export const SEEN_SLIPS: readonly (readonly [typed: readonly [string, string], digits: number, right: readonly [string, string]])[] = [
  [['ATMS', 'SF'], 9, ['AMTS', 'FS']], // Meiteshun Logistics
  [['CN', 'YQ'], 12, ['SWECN', 'YQ']], // Shouwu
  [['GZXH', 'YQWQ'], 10, ['GZXH', 'YQ']], // Xinghe Freight
  [['JESELE', 'YQ'], 10, ['JSELE', 'YQ']], // JS Express
  [['HWNO', 'YQ'], 10, ['HHWNO', 'YQ']], // HuaHan
  [['WNBA', 'YQ'], 10, ['WNBAA', 'YQ']], // WanbExpress
  [['JRT', 'PP'], 10, ['JRT', 'MM']], // JRT
  [['HTTY', 'GZ'], 12, ['HYYT', 'GZ']], // Huaya Express
  [['YNC', 'CN'], 12, ['YHC', 'CN']], // TipTop
  [['FM', 'XN'], 10, ['FM', 'CN']], // Feima
  [['LHGL', 'CD'], 8, ['LHGJ', 'CD']], // LinHan
  [['BYTCN', 'YQ'], 10, ['BTYCN', 'YQ']], // AnserX
];

/** Closing letters naming where the parcel leaves from (China, Guangzhou, Chengdu) or its service (HD): another letter can name another. */
const PLACE_TAILS = new Set(['CN', 'GZ', 'CD', 'HD']);
/** The shortest code whose moved letters are read: fewer letters say too little once one has moved. */
const SHORTEST_CODE = 4;

/** `typed` is `right` with two neighbouring letters swapped, one left out or one too many. */
export function movedLetter(typed: string, right: string): boolean {
  if (typed.length === right.length) {
    const at = [...right].findIndex((letter, index) => letter !== typed[index]);
    return at >= 0 && `${right.slice(0, at)}${right[at + 1] ?? ''}${right[at]}${right.slice(at + 2)}` === typed;
  }
  const [short, long] = typed.length < right.length ? [typed, right] : [right, typed];
  return long.length === short.length + 1 && [...long].some((_, index) => long.slice(0, index) + long.slice(index + 1) === short);
}

/** `typed` is `right` with one letter typed as another. */
export const wrongLetter = (typed: string, right: string): boolean => typed.length === right.length
  && [...right].filter((letter, at) => letter !== typed[at]).length === 1;

/**
 * A letter moved in the closing letters, or their last one typed as another, or any when they are the carrier's own. An O or
 * an I right after the digits can be one more digit.
 */
const slippedTail = (typed: string, { tail, ownTail }: Layout): boolean => typed !== '' && typed !== tail && !/^[OI]/.test(typed)
  && (movedLetter(typed, tail) || (!PLACE_TAILS.has(tail) && wrongLetter(typed, tail) && (ownTail === true || typed[0] === tail[0])));

/** A letter moved in the code, or a wrong one where the layout allows it. An O or an I right before the digits can be one more digit. */
const slippedCode = (typed: string, { code, line, tailOnly, ownTail }: Layout): boolean => !line && !tailOnly && !/[OI]$/.test(typed)
  && ((code.length >= SHORTEST_CODE && movedLetter(typed, code)) || (ownTail === true && wrongLetter(typed, code)));

/**
 * A Shouwu waybill with digits typed in its closing letters or after them: Y4Y, YQ12. The Y right behind the twelfth digit
 * says that the waybill's own digits are all there.
 */
const DIGITS_IN_TAIL = /^(SWECN\d{12}Y)(?:\dY|Q\d{1,2})$/;

/**
 * The waybill with its letters put right, when it is a slip of SEEN_SLIPS or one of these layouts with one slip in its code
 * or in its closing letters, or has digits among the closing letters.
 */
export function withLettersRight(number: string): string | undefined {
  const digitsInTail = DIGITS_IN_TAIL.exec(number);
  if (digitsInTail) return `${digitsInTail[1]}Q`;
  const [, start, digits, end] = /^([A-Z]{2,6})(\d{8,13})([A-Z]{0,4})$/.exec(number) ?? [];
  if (!start || !digits || end === undefined) return undefined;
  const seen = SEEN_SLIPS.find(([typed, length]) => typed[0] === start && length === digits.length && typed[1] === end);
  if (seen) return `${seen[2][0]}${digits}${seen[2][1]}`;
  for (const layout of LETTER_LAYOUTS) {
    if (digits.length !== layout.digits) continue;
    const whole = start.startsWith(layout.code) && start.length === layout.code.length + (layout.line ?? 0);
    if (whole ? slippedTail(end, layout) : end === layout.tail && slippedCode(start, layout)) {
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
