import { describe, expect, it } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { askedOnlyWhenNamed } from '../../core/testing/recognition.js';

describe('Delhivery detection', () => {
  it('offers Delhivery for thirteen and fourteen digits ending in a check digit from 0 to 6', () => {
    for (const number of ['1000000000016', '10000000000016']) {
      expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
      expect(detectCarrierMatch(number).candidates).toContain('delhivery');
    }
  });

  it('offers Delhivery for sixteen digits only when they start with 149 and end in a digit from 0 to 6', () => {
    expect(detectCarrierMatch('1490000000000016')).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(recognitionAskedCarriers('1490000000000016', { countryHint: 'IN' })[0]).toBe('delhivery');
    for (const countryHint of [undefined, 'FR', 'CO']) expect(askedOnlyWhenNamed('1490000000000016', 'delhivery', { countryHint })).toBe(true);
    for (const number of ['1490000000000019', '1500000000000016', '149000000000016']) {
      expect(detectCarrierMatch(number).candidates).not.toContain('delhivery');
    }
  });

  it('reads the waybill in the links Delhivery and Meesho give', () => {
    for (const link of ['www.delhivery.com/track-v2/package/', 'www.delhivery.com/track/package/', 'track.delhivery.com/p/']) {
      expect(parseTrackingInput(`https://${link}1490000000000016`), link)
        .toMatchObject({ trackingNumber: '1490000000000016', carrier: 'delhivery', confidence: 'high', source: 'link' });
    }
  });

  it('leaves out numbers starting with 0 or ending in 7, 8 or 9', () => {
    for (const number of ['0100000000001', '01000000000016', '1000000000017', '10000000000019']) {
      expect(detectCarrierMatch(number).candidates).not.toContain('delhivery');
    }
  });
});
