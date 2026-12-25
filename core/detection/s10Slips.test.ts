import { describe, expect, it } from 'vitest';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { detectCarrierMatch } from './detect.js';
import { normalizeTrackingNumber } from './normalize.js';
import { ruleFits } from './rules.js';
import { withoutSlip } from './s10Slips.js';

describe('slips in a postal item’s number', () => {
  it('reads an item with one digit typed twice as the item its check digit gives', () => {
    for (const typed of ['RR1123456785DE', 'RR1233456785DE', 'RR1234567855DE', 'rr 112 345 678 5 de']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('RR123456785DE');
    }
    expect(normalizeTrackingNumber('NN1123456785BR')).toBe('NN123456785BR');
    expect(detectCarrierMatch('CP1233456785AT')).toEqual(detectCarrierMatch('CP123456785AT'));
  });

  it('reads a letter of the country typed as the digit it looks like', () => {
    expect(normalizeTrackingNumber('RS123456785I1')).toBe('RS123456785IL');
    expect(normalizeTrackingNumber('RS123456785N0')).toBe('RS123456785NO');
    expect(normalizeTrackingNumber('RS123456785P1')).toBe('RS123456785PL');
  });

  it('leaves a number alone that no single slip explains', () => {
    for (const number of [
      'RR1234567890DE', // no digit twice in a row
      'RR1123456780DE', // the check digit fails without the second one
      'YL1123456785YQ', 'HW1123456785SZ', // forwarders' own ten digits
      'RR1123456785QQ', // no country
      'RS123456780I1', // the check digit fails
      'RS1234567851L', // Israel Post's own ten digits and a letter
      'RS123456785N1', // the Netherlands or Nicaragua
      'RS123456785DE',
    ]) expect(withoutSlip(number), number).toBeUndefined();
  });

  it('reads no shape a carrier issues', () => {
    const shapes = ['RS1123456785DE', 'CA1123456785AT', 'LT1123456785GB', 'EE1123456785CN', 'VV1123456785FR', 'RS123456785I1', 'RS123456785N0', 'LT123456785C0'];
    const takers = Object.entries(CARRIER_DEFINITIONS).flatMap(([carrier, { detectionRules }]) =>
      shapes.filter((shape) => detectionRules.some((rule) => ruleFits(rule, shape, shape))).map((shape) => `${carrier} ${shape}`));
    expect(takers).toEqual([]);
  });
});
