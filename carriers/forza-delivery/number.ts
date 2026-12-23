/**
 * The guía of a number that carries a piece's `1` after the guía's eight digits, which the tracker reads as the number
 * of another guía. Null for any other number.
 */
export function forzaPieceGuide(number: string): string | null {
  return /^FD\d{8}1$/.test(number) ? number.slice(0, -1) : null;
}
