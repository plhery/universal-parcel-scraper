/**
 * The waybills a number may stand for when no carrier's rule takes it and one letter slip parts it from
 * a forwarder's fixed layout.
 *
 * What it is: the numbers recognition can ask those forwarders' trackers about, the digits as typed
 * and the letters right. letterSlips.ts reads the slips that leave one reading; here a slip can leave
 * several, and only a tracker tells: YD is a letter off Yusuda's SYD and off YDH.
 * What it is not: no reading of the number. Detection, the Add sheets and links know it as typed. No carrier is
 * listed whose tracker shows a parcel under any number.
 */
import type { CarrierId } from '../../generated/catalog.js';
import { detectCarrierMatch } from './detect.js';
import { LETTER_LAYOUTS, movedLetter, wrongLetter, type Layout } from './letterSlips.js';
import { normalizeTrackingNumber } from './normalize.js';

/** A layout and the carrier asked about its waybills; without one, a number that may be such a waybill is asked nowhere. */
interface AskedLayout extends Pick<Layout, 'code' | 'line' | 'digits' | 'tail'> { readonly carrier?: CarrierId }

/** The carriers of LETTER_LAYOUTS that recognition can ask, by their code. */
const ASKED: Readonly<Record<string, CarrierId>> = {
  SWECN: 'shouwu', SYD: 'yusuda', JSE: 'js-express', TYZR: 'topyou', JRT: 'jrt', AMTS: 'mtscn',
};

const LAYOUTS: readonly AskedLayout[] = [
  ...LETTER_LAYOUTS.map(({ code, line, digits, tail }) => ({ code, line, digits, tail, carrier: ASKED[code] })),
  { carrier: 'ydh', code: 'YDH', digits: 10, tail: 'YQ' },
  { carrier: 'gzyl', code: 'YL', digits: 10, tail: 'YQ' },
  { carrier: 'four-seasons-fly', code: 'SJS', line: 2, digits: 10, tail: 'YQ' },
  { carrier: 'wanbexpress', code: 'WNB', line: 2, digits: 10, tail: 'YQ' },
  { carrier: 'jcex', code: 'JCE', line: 2, digits: 10, tail: 'YQ' },
  { carrier: 'jcex', code: 'JCB', digits: 10, tail: 'YQ' },
  { carrier: 'jcex', code: 'JCZ', digits: 10, tail: 'DH' },
  { carrier: 'tiptop', code: 'YHC', digits: 12, tail: 'CN' },
  { carrier: 'feima', code: 'FM', digits: 10, tail: 'CN' },
  { carrier: 'lingdong', code: 'SZLD', digits: 10, tail: '' },
  { carrier: 'nova-poshta', code: 'SHPL', digits: 10, tail: '' },
  { carrier: 'gofo-fr', code: 'GFFR', digits: 14, tail: '' },
];

/** The carriers asked about a repaired waybill. */
export const REPAIRED_CARRIERS: ReadonlySet<string> = new Set(LAYOUTS.flatMap(({ carrier }) => carrier ?? []));

/** The most trackers asked about one number: with more readings, its letters say too little. */
const MAX_READINGS = 3;
/** The shortest code whose slips are read; of a shorter one, only those in the closing letters. */
const SHORTEST_CODE = 3;

const KEYS = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
/** Pairs readers mistook for each other that no keyboard puts side by side. */
const MISREAD: ReadonlySet<string> = new Set(['OQ', 'QU', 'JL']);

/** Whether one letter is typed or read for the other: neighbours on the keyboard, or a pair of MISREAD. */
function mistaken(left: string, right: string): boolean {
  if (MISREAD.has([left, right].sort().join(''))) return true;
  const at = (letter: string) => {
    const row = KEYS.findIndex((keys) => keys.includes(letter));
    return { row, column: KEYS[row]!.indexOf(letter) };
  };
  const [upper, lower] = [at(left), at(right)].sort((a, b) => a.row - b.row) as [ReturnType<typeof at>, ReturnType<typeof at>];
  const across = lower.column - upper.column;
  // Each row sits half a key to the right of the one above.
  return upper.row === lower.row ? Math.abs(across) === 1 : lower.row === upper.row + 1 && (across === 0 || across === -1);
}

/** One letter left out, one too many, two neighbours swapped, or one mistaken for another. */
function slipped(typed: string, right: string): boolean {
  if (typed === right) return false;
  if (movedLetter(typed, right)) return true;
  const at = [...right].findIndex((letter, index) => letter !== typed[index]);
  return wrongLetter(typed, right) && mistaken(typed[at]!, right[at]!);
}

/** The letters before the digits as this layout has them, when one slip in its code or in its closing letters parts the number from it. */
function startsRead(start: string, end: string, { code, line = 0, tail }: AskedLayout): string[] {
  if (start.startsWith(code)) return start.length === code.length + line && end !== '' && tail !== '' && slipped(end, tail) ? [start] : [];
  if (end !== tail || code.length < SHORTEST_CODE) return [];
  const typed = start.slice(0, start.length - line);
  return slipped(typed, code) ? [`${code}${start.slice(typed.length)}`] : [];
}

/**
 * The forwarders' waybills, at most three and one for each carrier, that a number no rule takes may
 * stand for. None when a carrier that cannot be asked may have issued it too, since its answer would be missing.
 */
export function repairedWaybills(raw: string): { carrier: CarrierId; number: string }[] {
  const number = normalizeTrackingNumber(raw);
  const [, start, digits, end] = /^([A-Z]{2,7})(\d{8,14})([A-Z]{0,3})$/.exec(number) ?? [];
  // An O or an I beside the digits can be one more digit.
  if (!start || !digits || end === undefined || /[OI]$/.test(start) || /^[OI]/.test(end)) return [];
  const read = LAYOUTS.filter((layout) => layout.digits === digits.length)
    .flatMap((layout) => startsRead(start, end, layout).map((letters) => ({ carrier: layout.carrier, number: `${letters}${digits}${layout.tail}` })))
    // A waybill its carrier's rule refuses, as when a check digit fails, is none of its own.
    .filter(({ carrier, number: waybill }) => !carrier || takes(carrier, waybill));
  const asked = read.flatMap(({ carrier, number: waybill }) => (carrier ? [{ carrier, number: waybill }] : []));
  if (read.length > MAX_READINGS || asked.length < read.length || new Set(asked.map(({ carrier }) => carrier)).size < asked.length) return [];
  const detected = detectCarrierMatch(raw);
  return detected.carrier === 'unknown' && detected.candidates.length === 0 ? asked : [];
}

/** Whether detection offers the carrier for the waybill. */
function takes(carrier: CarrierId, waybill: string): boolean {
  const { carrier: named, candidates } = detectCarrierMatch(waybill);
  return named === carrier || candidates.includes(carrier);
}

/** The waybill `carrier` is asked about for a number that is one letter slip off its layout, if any. */
export function repairedWaybill(carrier: string, raw: string): string | undefined {
  return REPAIRED_CARRIERS.has(carrier) ? repairedWaybills(raw).find((read) => read.carrier === carrier)?.number : undefined;
}
