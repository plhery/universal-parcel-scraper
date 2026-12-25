import { describe, expect, it } from 'vitest';
import { COUNTRY_CODES } from '../../places/alpha3.js';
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

  it('leaves a carrier\'s own number alone, though its check digit holds without one of its digits', () => {
    for (const [number, carrier] of [
      ['AT1123456785TH', 'thhy'], ['RD1123456785HM', 'rongding'], ['ES1123456785CA', 'esoway'], ['VH1123456785US', 'veho'],
    ] as const) {
      expect(withoutSlip(number), number).toBeDefined();
      expect(normalizeTrackingNumber(number), number).toBe(number);
      const { carrier: detected, candidates } = detectCarrierMatch(number);
      expect([detected, ...candidates], number).toContain(carrier);
    }
    expect(normalizeTrackingNumber('AT9999999980TH')).toBe('AT9999999980TH');
  });

  it('takes no number from a rule that names its letters, whatever its letters and country', () => {
    const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
    const services = letters.flatMap((first) => letters.map((second) => first + second));
    const endings = [...new Set(COUNTRY_CODES.values())];
    const shapes = services.flatMap((service) => [
      ...endings.flatMap((country) => ['1123456785', '0012345675'].map((digits) => service + digits + country)),
      ...letters.flatMap((letter) => ['0', '1'].map((digit) => `${service}123456785${letter}${digit}`)),
    ]).filter((shape) => withoutSlip(shape));
    expect(shapes.length).toBeGreaterThan(50_000);
    const rules = Object.entries(CARRIER_DEFINITIONS).flatMap(([carrier, { detectionRules }]) => detectionRules.map((rule) => ({ carrier, rule })));
    const any = new RegExp(rules.map(({ rule }) => `(?:${rule.pattern})`).join('|'));
    const taken = shapes.filter((shape) => any.test(shape) && normalizeTrackingNumber(shape) !== shape);
    const takers = new Set(taken.flatMap((shape) => rules.filter(({ rule }) => ruleFits(rule, shape, shape)).map(({ carrier }) => carrier)));
    // E24 Metro's rule takes any fourteen hexadecimal characters.
    expect([...takers]).toEqual(['e24metro-ca']);
  });
});
