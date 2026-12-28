import { describe, expect, it } from 'vitest';
import { detectCarrierMatch } from './detect.js';
import { normalizeTrackingNumber } from './normalize.js';
import { parseTrackingInput } from './parse.js';
import { plainNumber, plainText } from './plainText.js';

// Synthetic numbers.
describe('plain numbers and texts', () => {
  it('takes away the marks no reader sees and writes hyphens, spaces and wide characters plainly', () => {
    for (const [text, plain] of [
      ['1234567891\u200b', '1234567891'], ['\u202a1234567891\u202c', '1234567891'], ['12345\u00ad67891', '1234567891'],
      ['1234\u20115678\u201391', '1234-5678-91'], ['1234\u00a05678\u202f91', '1234 5678 91'],
      ['ＳＦ１２３４－５６７８', 'SF1234-5678'], ['1234ー5678', '1234-5678'],
    ] as const) expect(plainNumber(text), JSON.stringify(text)).toBe(plain);
  });

  it('leaves words, sentences and line breaks as they are', () => {
    for (const text of ['Größe – 2 Teile', 'Ihr Paket\r\nist da\u2028heute', 'スーパー 12', 'Livré\tà Paris']) expect(plainText(text)).toBe(text);
  });

  it('has a mark or a long dash part a number from what stands beside it', () => {
    for (const text of [
      'Your tracking number is 1234567891—keep it.', 'Sendungsnummer 1234567891–Zustellung morgen', 'Sendungsnummer 1234567891–24.12.2026',
      'Tracking number 1234567891—2 boxes', 'Tracking numbers 1234567891–1234567809', 'Tracking number: 1234567891\u200bDelivered',
      'Tracking number: 1234567891\u200bTRACK PARCEL', 'Tracking number: 1234567891\ufeff2 items',
    ]) expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '1234567891' });
    expect(parseTrackingInput('Your parcel\u200bRR123456785DE has left')).toMatchObject({ trackingNumber: 'RR123456785DE', confidence: 'high' });
  });

  it('reads a number whose own groups a mark or a long dash parts', () => {
    for (const [text, number] of [
      ['Tracking number: 1234\u200b5678\u200b91', '1234567891'], ['Tracking number: 1Z999AA1–0123–4567–84', '1Z999AA10123456784'],
      ['Air waybill 810–12345675', '81012345675'],
    ] as const) expect(normalizeTrackingNumber(parseTrackingInput(text).trackingNumber), text).toBe(number);
    expect(parseTrackingInput('1234–5678–91').trackingNumber).toBe('1234-5678-91');
  });

  it('reads a number as if a long dash elsewhere in the text were not there', () => {
    for (const text of [
      'Tracking number: 1234567891 Mo–Fr 9–17 Uhr', 'Mo–Fr 9–17 Uhr. Sendungsnummer 1234567891', 'Tracking number: 1234567891 2–4 days',
      'Tracking number: 1234567891 – 24.12.2026', 'Sendungsnummer 1234567891 24–26.12.2026',
    ]) expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '1234567891' });
    for (const text of ['1Z999AA10123456784 9–17 Uhr', '1Z999AA10123456784–24.12.2026', '1Z999AA10123456784 24–26.12.2026', '1Z999AA10123456784–2026-12-24']) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '1Z999AA10123456784', carrier: 'ups', confidence: 'high' });
    }
  });

  it('takes no day behind a dash for a part of the number', () => {
    for (const text of ['123456789012–24.12.2026', '123456789012–2026-12-24', '123456789012 24–26.12.2026', '123456789012–12月24日']) {
      expect(parseTrackingInput(text).trackingNumber, text).toBe('123456789012');
    }
    for (const text of ['Tracking number: 2150 0000 0123 4567 24–26.12.2026', '2150000001234567 24–26.12.2026', '24–26.12.2026 2150000001234567', '24–26.12.2026\n2150000001234567']) {
      expect(normalizeTrackingNumber(parseTrackingInput(text).trackingNumber), text).toBe('2150000001234567');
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
