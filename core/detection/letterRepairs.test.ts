import { describe, expect, it } from 'vitest';
import { REPAIRED_CARRIERS, repairedWaybill, repairedWaybills } from './letterRepairs.js';
import { detectCarrierMatch, normalizeTrackingNumber } from './index.js';
import { CARRIER_RECOGNITION_RANKS } from '../../generated/recognition.js';

// Numbers here are made up: their digits sit beyond the ranges in use.
describe('Waybills a number one letter slip away may stand for', () => {
  const read: [typed: string, ...waybills: [carrier: string, waybill: string][]][] = [
    // A letter of the code left out, where two forwarders' codes are left.
    ['YD9999999970YQ', ['yusuda', 'SYD9999999970YQ'], ['ydh', 'YDH9999999970YQ']],
    ['JSLQ9999999970YQ', ['js-express', 'JSELQ9999999970YQ'], ['four-seasons-fly', 'SJSLQ9999999970YQ']],
    // One left out, without closing letters.
    ['HPL9999999970', ['nova-poshta', 'SHPL9999999970']], ['szl 9999 9999 70', ['lingdong', 'SZLD9999999970']],
    // One too many, two swapped, or one typed for its neighbour.
    ['SYYD9999999970YQ', ['yusuda', 'SYD9999999970YQ']], ['TZYRB0099999970YQ', ['topyou', 'TYZRB0099999970YQ']],
    ['TYRB0099999970YQ', ['topyou', 'TYZRB0099999970YQ']], ['GFRR99999999999902', ['gofo-fr', 'GFFR99999999999902']],
    ['SWEVN999999999970YQ', ['shouwu', 'SWECN999999999970YQ']],
    // The closing letters, a Q read as a U.
    ['YL9999999970YU', ['gzyl', 'YL9999999970YQ']],
  ];
  it.each(read.map(([typed, ...waybills]) => ({ typed, waybills })))('reads $typed', ({ typed, waybills }) => {
    expect(repairedWaybills(typed)).toEqual(waybills.map(([carrier, number]) => ({ carrier, number })));
    for (const [carrier, number] of waybills) {
      expect(repairedWaybill(carrier, typed)).toBe(number);
      // The carrier's own rule takes the waybill, and the number typed keeps its letters.
      const detected = detectCarrierMatch(number);
      expect([detected.carrier, ...detected.candidates]).toContain(carrier);
      expect(repairedWaybills(number)).toEqual([]);
      expect(normalizeTrackingNumber(typed)).toBe(typed.toUpperCase().replaceAll(' ', ''));
    }
    expect(repairedWaybill('dhl', typed)).toBeUndefined();
  });

  it.each([
    // Two slips, a digit too few, or letters no reader mistakes for the code's.
    'YH9999999970YK', 'YD999999970YQ', 'SPD9999999970YQ', 'SHKL9999999970',
    // The code whole, its line's letter left out or one too many: that letter is not made up.
    'TYZR0099999970YQ', 'TYZRBB0099999970YQ',
    // A slip in a code of two letters, which other forwarders' codes are too.
    'YK9999999970YQ', 'YLL9999999970YQ',
    // GOFO France's check digit failing with the letters right.
    'GFRR99999999999970',
    // Juxi Express's, whose waybills no tracker of its own is asked about.
    'JXVUS9999999970YQ', 'JXCZ9999999970YQ',
    // Three letters and twelve digits, which too many senders print.
    'HC999999999970',
    // An O or an I beside the digits, which can be one more digit.
    'YDO9999999970YQ', 'YL9999999970IQ',
    // A number a carrier's rule takes as typed, and plain digits.
    'SEJEB9999999970YQ', 'SYD9999999970YQ', 'JSEAB9999999970YQ', '9999999970', '',
  ])('leaves %s', (typed) => {
    expect(repairedWaybills(typed)).toEqual([]);
  });

  it('names only carriers whose tracker recognition asks', () => {
    expect([...REPAIRED_CARRIERS].filter((carrier) => CARRIER_RECOGNITION_RANKS[carrier] === undefined)).toEqual([]);
  });
});
