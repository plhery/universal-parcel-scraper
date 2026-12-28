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

  it('has a number read whole however it was copied', () => {
    for (const text of ['1Z999AA10123456784\u200b', '\u200e1Z999AA10123456784', '1Z999AA1\u20110123456784', '１Ｚ９９９ＡＡ１０１２３４５６７８４']) {
      expect(normalizeTrackingNumber(text), text).toBe('1Z999AA10123456784');
      expect(detectCarrierMatch(text), text).toMatchObject({ carrier: 'ups', confidence: 'high' });
      expect(parseTrackingInput(text), text).toMatchObject({ carrier: 'ups', confidence: 'high', source: 'number' });
    }
  });
});
