import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { isCpfNumber, isValidCpf } from './index.js';

const carriers = new URL('../../carriers/', import.meta.url);
// The one ending of nine digits that carries both check digits, found and never written down:
// a CPF written out could be a real person's.
const completed = (base: string) => base + Array.from({ length: 100 }, (_, at) => String(at).padStart(2, '0'))
  .find((ending) => isValidCpf(base + ending))!;

describe('isCpfNumber', () => {
  it('reads a valid CPF as one only in Brazil', () => {
    const cpf = completed('123456789');
    expect(isCpfNumber(cpf, 'BR')).toBe(true);
    expect(isCpfNumber(` ${cpf} `, ' br ')).toBe(true);
    expect(isCpfNumber(`${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`, 'BR')).toBe(true);
    // A page's no-break hyphen, copied with it.
    expect(isCpfNumber(`${cpf.slice(0, 9)}\u2011${cpf.slice(9)}`, 'BR')).toBe(true);
    for (const country of [undefined, null, '', 'PT', 'US']) expect(isCpfNumber(cpf, country)).toBe(false);
    // Wrong check digits, eleven equal digits and other lengths are no CPF.
    expect(isCpfNumber('12345678901', 'BR')).toBe(false);
    expect(isCpfNumber('00000000000', 'BR')).toBe(false);
    expect(isCpfNumber(cpf.slice(1), 'BR')).toBe(false);
  });

  it('matches no shipment number a carrier serving Brazil was seen to issue', () => {
    const brazilian = readdirSync(carriers).filter((id) => {
      const countries = (CARRIER_DEFINITIONS as Record<string, { countries?: readonly string[] }>)[id]?.countries ?? [];
      return countries.length === 0 || countries.includes('BR');
    });
    const issued = brazilian.flatMap((id) => {
      try {
        const { records } = JSON.parse(readFileSync(new URL(`${id}/numbers.json`, carriers), 'utf8')) as
          { records: { number: string; evidence: string }[] };
        return records.filter(({ evidence }) => evidence === 'public_shipment_report' || evidence === 'merchant_published_example');
      } catch { return []; }
    });
    expect(issued.length).toBeGreaterThan(100);
    expect(issued.filter(({ number }) => isCpfNumber(number, 'BR')).map(({ number }) => number)).toEqual([]);
  });
});
