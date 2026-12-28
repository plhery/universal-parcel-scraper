import { describe, expect, it } from 'vitest';
import { detectCarrierMatch } from './detect.js';
import { normalizeTrackingNumber } from './normalize.js';
import { parseTrackingInput } from './parse.js';
import { plainText } from './plainText.js';

// Synthetic numbers.
describe('plain text', () => {
  it('takes away the marks no reader sees and writes hyphens, spaces and wide characters plainly', () => {
    for (const [text, plain] of [
      ['1234567891\u200b', '1234567891'], ['\u202a1234567891\u202c', '1234567891'], ['12345\u00ad67891', '1234567891'],
      ['1234\u20115678\u201391', '1234-5678-91'], ['1234\u00a05678\u202f91', '1234 5678 91'],
      ['ＳＦ１２３４－５６７８', 'SF1234-5678'], ['1234ー5678', '1234-5678'],
    ] as const) expect(plainText(text), JSON.stringify(text)).toBe(plain);
  });

  it('leaves words, sentences and line breaks as they are', () => {
    for (const text of ['Größe – 2 Teile', 'Ihr Paket\r\nist da\u2028heute', 'スーパー 12', 'Livré\tà Paris']) expect(plainText(text)).toBe(text);
  });

  it('leaves a sentence apart from the number before it', () => {
    expect(plainText('1234567891—keep it')).toBe('1234567891—keep it');
    expect(plainText('RR123456785DE\u200bTrack your parcel')).toBe('RR123456785DE Track your parcel');
    expect(plainText('1234\u200b5678\u200bAB')).toBe('12345678AB');
    for (const text of ['Your tracking number is 1234567891—keep it.', 'Sendungsnummer 1234567891–Zustellung morgen', 'Tracking number: 1234567891\u200bDelivered']) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '1234567891' });
    }
  });

  it('has a number read whole however it was copied', () => {
    for (const text of ['1Z999AA10123456784\u200b', '\u200e1Z999AA10123456784', '1Z999AA1\u20110123456784', '１Ｚ９９９ＡＡ１０１２３４５６７８４']) {
      expect(normalizeTrackingNumber(text), text).toBe('1Z999AA10123456784');
      expect(detectCarrierMatch(text), text).toMatchObject({ carrier: 'ups', confidence: 'high' });
      expect(parseTrackingInput(text), text).toMatchObject({ carrier: 'ups', confidence: 'high', source: 'number' });
    }
  });
});
