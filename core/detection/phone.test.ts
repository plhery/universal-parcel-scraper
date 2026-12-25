import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { recognitionCandidates } from '../catalog/recognition.js';
import { isPhoneNumber, isValidDhlExpressWaybill } from './index.js';

const carriers = new URL('../../carriers/', import.meta.url);

/** Numbers a courier of another country issued for its own deliveries there, so no reader of the phone's country tracks one. */
const DOMESTIC_ELSEWHERE = new Set([
  '87024626367', // Domina, documents inside Colombia
]);

describe('phone numbers', () => {
  it('reads a Paraguayan mobile number as dialled at home', () => {
    for (const number of ['0981000001', '0971 000 002', '0991-000-003', '0961000004', '0986000006'])
      expect(isPhoneNumber(number, 'PY'), number).toBe(true);
    expect(isPhoneNumber('0981000001', ' py ')).toBe(true);
  });

  it('reads a Kazakh mobile number as dialled at home', () => {
    for (const number of ['87010000001', '8 747 000 00 02', '8-777-000-00-03', '87080000004'])
      expect(isPhoneNumber(number, 'KZ'), number).toBe(true);
    // A landline, codes no operator has, the form with the country's code, a digit less and a digit more.
    for (const number of ['87270000001', '87030000001', '87790000001', '77010000001', '8701000000', '870100000011'])
      expect(isPhoneNumber(number, 'KZ'), number).toBe(false);
    expect(isPhoneNumber('87010000001', 'DE')).toBe(false);
    expect(recognitionCandidates('87010000001', { countryHint: 'KZ' })).toEqual([]);
    expect(recognitionCandidates('87010000001', { countryHint: 'DE' })).not.toEqual([]);
  });

  it('needs the reader country', () => {
    for (const country of [undefined, null, '', 'AR', 'BR', 'PRY'])
      expect(isPhoneNumber('0981000001', country), String(country)).toBe(false);
  });

  it('leaves other ranges, lengths and letters alone', () => {
    for (const number of ['0960000001', '0987000001', '0990000001', '0981 00000', '09810000011', '981000001', 'A981000001', '+595981000001'])
      expect(isPhoneNumber(number, 'PY'), number).toBe(false);
  });

  it('leaves a number with a passing DHL Express check digit to DHL Express', () => {
    // 98100000 is 5 modulo 7.
    expect(isValidDhlExpressWaybill('0981000005')).toBe(true);
    expect(isPhoneNumber('0981000005', 'PY')).toBe(false);
  });

  it('asks no carrier about a phone number of the caller country', () => {
    expect(recognitionCandidates('0981000001', { countryHint: 'PY' })).toEqual([]);
    expect(recognitionCandidates('0981000001', { countryHint: 'IE' })).not.toEqual([]);
  });

  it('matches no shipment number a carrier was seen to issue, in any country', () => {
    const issued = readdirSync(carriers).flatMap((id) => {
      try {
        const { records } = JSON.parse(readFileSync(new URL(`${id}/numbers.json`, carriers), 'utf8')) as
          { records: { number: string; evidence: string }[] };
        return records.filter(({ evidence }) => evidence === 'public_shipment_report' || evidence === 'merchant_published_example');
      } catch { return []; }
    });
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const countries = [...letters].flatMap((first) => [...letters].map((second) => first + second));
    expect(issued.length).toBeGreaterThan(1_000);
    expect(issued.filter(({ number }) => !DOMESTIC_ELSEWHERE.has(number) && countries.some((country) => isPhoneNumber(number, country)))
      .map(({ number }) => number)).toEqual([]);
  });
});
