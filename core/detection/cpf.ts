import type { CarrierId } from '../../generated/catalog.js';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { CHECKSUMS } from './checksums.js';
import { plainNumber } from './plainText.js';
import { ruleFits } from './rules.js';

/**
 * Brazilian CPF numbers typed as tracking numbers. A CPF is a person's tax id:
 * Braspress's tracker finds the shipments addressed to one, and no universal
 * provider tracks it.
 * What it is not: no reading without Brazil as the country, and no number that
 * a check-digit rule of a carrier serving Brazil, or of one without a country,
 * accepts.
 */

// Eleven digits, as a CPF is written with or without its dots and dash: 000.000.000-00.
const WRITTEN = /^\d{3}\.?\d{3}\.?\d{3}[-.]?\d{2}$/;

function checkDigit(digits: string, length: number): number {
  let sum = 0;
  for (let index = 0; index < length; index += 1) sum += Number(digits[index]) * (length + 1 - index);
  return sum % 11 < 2 ? 0 : 11 - sum % 11;
}

/**
 * Whether the text is a CPF with valid check digits, written bare or as
 * 000.000.000-00. Eleven equal digits pass the arithmetic but are no CPF, as
 * Braspress's own form holds.
 */
export function isValidCpf(raw: string): boolean {
  const written = typeof raw === 'string' ? plainNumber(raw).trim() : '';
  if (!WRITTEN.test(written)) return false;
  const digits = written.replace(/\D/g, '');
  if (/^(\d)\1{10}$/.test(digits)) return false;
  return checkDigit(digits, 9) === Number(digits[9]) && checkDigit(digits, 10) === Number(digits[10]);
}

/**
 * Whether the number is a CPF read in `country` (ISO 3166-1 alpha-2), which must
 * be Brazil: a valid CPF that no check-digit rule of a carrier serving Brazil,
 * or of one without a country, claims. False without a country.
 */
export function isCpfNumber(raw: string, country?: string | null): boolean {
  if (country?.trim().toUpperCase() !== 'BR' || !isValidCpf(raw)) return false;
  const number = plainNumber(raw).replace(/\D/g, '');
  return !(Object.keys(CARRIER_DEFINITIONS) as CarrierId[]).some((carrier) => {
    const { countries = [], detectionRules } = CARRIER_DEFINITIONS[carrier];
    return (countries.length === 0 || countries.includes('BR')) && detectionRules.some((rule) =>
      rule.checksum !== undefined && ruleFits(rule, number, number) && CHECKSUMS[rule.checksum](number));
  });
}
