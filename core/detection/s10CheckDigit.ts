/**
 * The UPU S10 check digit of a nine-digit serial, on its own so that
 * normalization can read it without importing the validators in s10.ts.
 */

/** The check digit of eight digits: weights 8, 6, 4, 2, 3, 5, 9, 7, then 11 minus the sum mod 11. */
export function s10CheckDigit(serial: string): number {
  const weights = [8, 6, 4, 2, 3, 5, 9, 7];
  const sum = weights.reduce((total, weight, index) => total + Number(serial[index]) * weight, 0);
  const rawCheckDigit = 11 - (sum % 11);
  return rawCheckDigit === 10 ? 0 : rawCheckDigit === 11 ? 5 : rawCheckDigit;
}

/** Whether the ninth of nine digits checks the first eight. */
export function hasS10CheckDigit(digits: string): boolean {
  return Number(digits[8]) === s10CheckDigit(digits);
}
