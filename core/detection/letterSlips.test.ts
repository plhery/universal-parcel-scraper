import { describe, expect, it } from 'vitest';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import type { CarrierId } from '../../generated/catalog.js';
import { detectCarrierMatch } from './index.js';
import { LETTER_LAYOUTS, SEEN_SLIPS, withCodeOnce, withLettersRight } from './letterSlips.js';
import { normalizeTrackingNumber } from './normalize.js';
import { ruleFits } from './rules.js';

// Numbers here are made up: their digits sit beyond the ranges in use.
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

describe('Letters of a waybill that are one carrier\'s own', () => {
  const read: readonly (readonly [carrier: CarrierId, typed: string, waybill: string])[] = [
    // One of the closing letters missing, swapped, too many or, the last one, wrong.
    ['shouwu', 'SWECN999999999970Y', 'SWECN999999999970YQ'], ['shouwu', 'swecn 9999 9999 9970 yk', 'SWECN999999999970YQ'],
    ['shouwu', 'SWECN999999999970YO', 'SWECN999999999970YQ'], ['shouwu', 'SWECN999999999970YQJ', 'SWECN999999999970YQ'],
    ['xinghe-freight', 'GZXH9999999970Q', 'GZXH9999999970YQ'], ['yusuda', 'SYD9999999970YD', 'SYD9999999970YQ'],
    ['js-express', 'JSELB9999999970Y', 'JSELB9999999970YQ'], ['juxi-express', 'JXCUS9999999970Y', 'JXCUS9999999970YQ'],
    ['huahan', 'HHWXO9999999970Y', 'HHWXO9999999970YQ'], ['topyou', 'TYZRB0099999970Q', 'TYZRB0099999970YQ'],
    ['jrt', 'JRT9999999970M', 'JRT9999999970MM'], ['mtscn', 'AMTS999999970FSU', 'AMTS999999970FS'],
    ['starintlship', 'DHHL99999970CCN', 'DHHL99999970CN'], ['sxw-express', 'SXW999999999970L', 'SXW999999999970'],
    // Two letters of the code swapped, one missing or one too many.
    ['shouwu', 'SWENC999999999970YQ', 'SWECN999999999970YQ'], ['shouwu', 'sewcn 9999 9999 9970 yq', 'SWECN999999999970YQ'],
    ['shouwu', 'SWECNZ999999999970YQ', 'SWECN999999999970YQ'], ['xinghe-freight', 'GXH9999999970YQ', 'GZXH9999999970YQ'],
    ['xinghe-freight', 'GZH9999999970YQ', 'GZXH9999999970YQ'], ['huaya-express', 'HYTY999999999970GZ', 'HYYT999999999970GZ'],
    ['jifan', 'JFG999999970CN', 'JFGJ999999970CN'], ['xyl-ships', 'FLXP9999999970DH', 'FXLP9999999970DH'],
    ['aliexpress', 'DOFR9999999999970H', 'DOFR9999999999970HD'],
    // Either closing letter wrong, where the letters are one forwarder's.
    ['xyl-ships', 'NUDE9999999970E', 'NUDE9999999970EX'], ['xyl-ships', 'nude 9999 9999 70 rx', 'NUDE9999999970EX'],
    ['xyl-ships', 'NUDE9999999970EZ', 'NUDE9999999970EX'], ['xyl-ships', 'FXLP9999999970GH', 'FXLP9999999970DH'],
    // A wrong letter in the code before closing letters that are one forwarder's.
    ['mtscn', 'AMYS999999970FS', 'AMTS999999970FS'], ['mtscn', 'SMTS999999970FS', 'AMTS999999970FS'],
    ['jrt', 'JRY9999999970MM', 'JRT9999999970MM'],
    // Slips readers made that the layouts don't read.
    ['mtscn', 'ATMS999999970SF', 'AMTS999999970FS'], ['xinghe-freight', 'GZXH9999999970YQWQ', 'GZXH9999999970YQ'],
    ['js-express', 'jesele 9999999970 yq', 'JSELE9999999970YQ'], ['huahan', 'HWNO9999999970YQ', 'HHWNO9999999970YQ'],
    ['wanbexpress', 'WNBA9999999970YQ', 'WNBAA9999999970YQ'], ['jrt', 'JRT9999999970PP', 'JRT9999999970MM'],
    ['tiptop', 'YNC999999999970CN', 'YHC999999999970CN'], ['feima', 'FM9999999970XN', 'FM9999999970CN'],
    ['shouwu', 'CN999999999970YQ', 'SWECN999999999970YQ'], ['huaya-express', 'HTTY999999999970GZ', 'HYYT999999999970GZ'],
    ['linhan', 'LHGL99999970CD', 'LHGJ99999970CD'], ['anserx', 'bytcn 9999 9999 70 yq', 'BTYCN9999999970YQ'],
    // An O typed for a zero among AnserX's digits, its code right or its T and Y swapped.
    ['anserx', 'BTYCNO999999970YQ', 'BTYCN0999999970YQ'], ['anserx', 'bytcn o999 9999 7o yq', 'BTYCN0999999970YQ'],
    // Digits in the closing letters or after them.
    ['shouwu', 'SWECN999999999970Y4Y', 'SWECN999999999970YQ'], ['shouwu', 'swecn 9999 9999 9970 yq 12', 'SWECN999999999970YQ'],
    ['shouwu', 'SWECN999999999970YQ1', 'SWECN999999999970YQ'],
  ];
  it.each(read)('reads as %s\'s %s: %s', (carrier, typed, waybill) => {
    expect(normalizeTrackingNumber(typed)).toBe(waybill);
    expect(normalizeTrackingNumber(waybill)).toBe(waybill);
    expect(detectCarrierMatch(typed)).toMatchObject({ carrier, confidence: 'high' });
  });

  it.each<readonly [CarrierId, string, string]>([
    ['four-px', '4PX4PX3001521662170CN', '4PX3001521662170CN'], ['four-px', '4px 4px 3001 5216 6217 0cn', '4PX3001521662170CN'],
    ['four-px', '4PX4PX3069999999990CN', '4PX3069999999990CN'],
    ['xinghe-freight', 'GZXHGZXH9999999970YQ', 'GZXH9999999970YQ'], ['js-express', 'JSEJSEAB9999999970YQ', 'JSEAB9999999970YQ'],
    ['topyou', 'TYZRTYZRB0099999970YQ', 'TYZRB0099999970YQ'], ['sxw-express', 'SXWSXW999999999970', 'SXW999999999970'],
  ])('reads as %s\'s, its code typed twice, %s: %s', (carrier, typed, waybill) => {
    expect(normalizeTrackingNumber(typed)).toBe(waybill);
    expect(detectCarrierMatch(typed)).toMatchObject({ carrier, confidence: 'high' });
  });

  it.each([
    // A code typed twice before another length, other closing letters or another code stays.
    '4PX4PX300152166217CN', '4PX4PX3001521662170', '4PX4XP3001521662170CN', 'GZXHGZXH999999970YQ', 'GZXHSWECN999999999970YQ',
    'JSEJSE9999999970YQ',
    // BYT's own numbers, AnserX's letters with one TopYou's waybills hold, around another count of digits or before another
    // country's letters.
    'BYT99999999999970', 'BTYZCN9999999970YQ', 'BYTCN999999970YQ', 'BYTCNO99999970YQ', 'BYTUS9999999970YQ', 'BYTUSO999999970YQ',
    // A digit too few or too many is never made up.
    'SWECN99999999970Y', 'SWECN9999999999970Y', 'JRT999999970M', 'HYTY99999999970GZ',
    'SWECN99999999970Y4Y', 'SWECN9999999999970YQ12',
    // Digits behind the waybill that can be the next one's, and digits in another forwarder's closing letters.
    'SWECN999999999970YQ123', 'GZXH9999999970YQ12',
    // An O or an I beside the digits, which can be one more digit.
    'JSEAB9999999970OYQ', 'GZXH9999999970IYQ', 'AMTSO999999970FS', 'SXW999999999970O',
    // The digits without any closing letter, which a shop's order number can be, and two slips at once.
    'SWECN999999999970', 'JRT9999999970', 'SZL9999999970', 'HPL9999999970', 'SWENC999999999970YX', 'SYD9999999970YKK', 'GZXH9999999970YQETT',
    // Another letter in the code, which can name another forwarder, or a slip in a code of three letters.
    'SWEHK999999999970YQ', 'GZXA9999999970YQ', 'JFHJ999999970CN', 'YED9999999970YQ', 'SDY9999999970YQ',
    // Letters one off two forwarders': Yusuda's SYD and YDH's, JS Express's JSE and Four Seasons Fly's SJS or JCEX's JCE and
    // JCB, HuaHan's HHW and Haihehui's HHH, Juxi Express's JXC and JCEX's JCE.
    'YD9999999970YQ', 'JSYD9999999970YQ', 'JSLQ9999999970YQ', 'JEZK9999999970YQ', 'JSCB9999999970YQ', 'HHHH9999999970YQ',
    'JCCUS9999999970YQ',
    // The code whole with a letter of its line missing, and a JS Express waybill without its J, which iMile's tracker knows as it is.
    'JSER9999999970YQ', 'JXCZ9999999970YQ', 'SELB9999999970YQ',
    // Closing letters naming another place, and another carrier's name.
    'HYYT999999999970GD', 'LHGJ99999970CQ', 'VHGJ99999970CD', 'DOFR9999999999970HU', 'DHHL99999970CA', 'DHL99999970CN',
  ])('leaves %s as typed', (typed) => {
    expect(normalizeTrackingNumber(typed)).toBe(typed);
  });

  /** Every number one letter off the layout, in its code or its closing letters. */
  function slips({ code, line = 0, digits, tail }: (typeof LETTER_LAYOUTS)[number]): Set<string> {
    const near = (word: string) => [
      ...LETTERS.flatMap((letter) => Array.from({ length: word.length + 1 }, (_, at) => word.slice(0, at) + letter + word.slice(at))),
      ...[...word].flatMap((_, at) => [word.slice(0, at) + word.slice(at + 1), ...LETTERS.map((letter) => word.slice(0, at) + letter + word.slice(at + 1))]),
      ...[...word].slice(1).map((letter, at) => word.slice(0, at) + letter + word[at] + word.slice(at + 2)),
    ];
    const serial = '9'.repeat(digits - 2) + '70';
    return new Set([...near(code).map((typed) => typed + 'B'.repeat(line) + serial + tail), ...near(tail).map((typed) => code + 'B'.repeat(line) + serial + typed)]);
  }

  it('reads no code typed twice that a carrier\'s rule takes as typed', () => {
    const rules = Object.entries(CARRIER_DEFINITIONS).flatMap(([carrier, { detectionRules }]) => detectionRules.map((rule) => ({ carrier, rule })));
    const waybills = LETTER_LAYOUTS.map(({ code, line = 0, digits, tail }) => ({ code, waybill: `${code}${'B'.repeat(line)}${'9'.repeat(digits - 2)}70${tail}` }));
    for (const { code, waybill } of [...waybills, { code: '4PX', waybill: '4PX3001521662170CN' }]) {
      expect(withCodeOnce(code + waybill)).toBe(waybill);
      expect(withCodeOnce(waybill)).toBeUndefined();
      expect(rules.filter(({ rule }) => ruleFits(rule, code + waybill, code + waybill)).map(({ carrier, rule }) => `${carrier} ${rule.pattern}`), waybill).toEqual([]);
    }
  });

  it('reads no slip seen before that a carrier\'s rule takes as typed, and gives it letters one carrier knows', () => {
    for (const [[start, end], digits, [code, tail]] of SEEN_SLIPS) {
      const serial = '9'.repeat(digits - 2) + '70';
      const typed = start + serial + end;
      expect(normalizeTrackingNumber(typed)).toBe(code + serial + tail);
      const rules = Object.entries(CARRIER_DEFINITIONS).flatMap(([carrier, { detectionRules }]) => detectionRules.filter((rule) => ruleFits(rule, typed, typed)).map((rule) => `${carrier} ${rule.pattern}`));
      expect(rules, typed).toEqual([]);
      const { carrier, candidates = [] } = detectCarrierMatch(code + serial + tail);
      expect([...new Set([...(carrier === 'unknown' ? [] : [carrier]), ...candidates])], typed).toHaveLength(1);
    }
  });

  it('reads no slip that is a moved letter away from another carrier\'s waybill too', () => {
    // Moved letters alone, for the codes without a line and the listed slips. Only the rules that name the letters before
    // the digits count, and not one for a run of letters and digits alike.
    const named = (pattern: string) => /[A-Z]{2}/.test(pattern.replace(/\(\?![^)]*\)|\[[^\]]*\]/g, '').split('\\d')[0]!);
    const rules = Object.entries(CARRIER_DEFINITIONS).flatMap(([carrier, { detectionRules }]) => detectionRules
      .filter(({ pattern }) => !/\[[^\]]*[A-Z]-[A-Z][^\]]*(?:0-9|\\d)|0-9A/.test(pattern) && named(pattern))
      .map(({ pattern }) => ({ carrier, pattern, every: new RegExp(pattern, 'm') })));
    const moved = (word: string) => [
      ...LETTERS.flatMap((letter) => Array.from({ length: word.length + 1 }, (_, at) => word.slice(0, at) + letter + word.slice(at))),
      ...[...word].map((_, at) => word.slice(0, at) + word.slice(at + 1)),
      ...[...word].slice(1).map((letter, at) => word.slice(0, at) + letter + word[at] + word.slice(at + 2)),
    ];
    const codes = LETTER_LAYOUTS.filter(({ line, tailOnly }) => !line && !tailOnly).flatMap((layout) => {
      const serial = '9'.repeat(layout.digits - 2) + '70';
      const right = layout.code + serial + layout.tail;
      return [...slips(layout)].filter((typed) => typed.endsWith(serial + layout.tail) && withLettersRight(typed) === right)
        .map((typed) => ({ start: typed.slice(0, -(serial + layout.tail).length), serial, end: layout.tail, right, ownTail: layout.ownTail }));
    });
    const seen = SEEN_SLIPS.map(([[start, end], digits, [code, tail]]) => {
      const serial = '9'.repeat(digits - 2) + '70';
      return { start, serial, end, right: code + serial + tail, ownTail: undefined };
    });
    for (const { start, serial, end, right, ownTail } of [...codes, ...seen]) {
      const near = [...moved(start).map((word) => word + serial + end), ...moved(end).map((word) => start + serial + word)].join('\n');
      const { carrier: own, candidates: [offered] = [] } = detectCarrierMatch(right);
      const others = rules.filter(({ carrier, every }) => carrier !== own && carrier !== offered && every.test(near)
        // A rule for any closing letters says nothing against closing letters that are one forwarder's.
        && !(ownTail && !every.source.includes(end)));
      expect(others.map(({ carrier, pattern }) => `${carrier} ${pattern}`), start + serial + end).toEqual([]);
    }
  });

  it('reads no number a carrier\'s rule takes as typed, and each as one carrier\'s', () => {
    const rules = Object.entries(CARRIER_DEFINITIONS).flatMap(([carrier, { detectionRules }]) => detectionRules.map((rule) => ({ carrier, rule })));
    for (const layout of LETTER_LAYOUTS) {
      const waybill = `${layout.code}${'B'.repeat(layout.line ?? 0)}${'9'.repeat(layout.digits - 2)}70${layout.tail}`;
      const { carrier, confidence } = detectCarrierMatch(waybill);
      expect(confidence, waybill).toBe('high');
      for (const typed of slips(layout)) {
        const right = withLettersRight(typed);
        if (right === undefined) continue;
        expect(right, typed).toBe(waybill);
        expect(rules.filter(({ carrier: other, rule }) => other !== carrier && ruleFits(rule, typed, typed)).map(({ carrier: other, rule }) => `${other} ${rule.pattern}`), typed).toEqual([]);
      }
    }
  });
});
