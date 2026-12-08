/**
 * GLS parcel number check digit.
 *
 * What it is: the check used by the `"gls"` detection rules on 12-digit
 * numbers, which are otherwise shared with FedEx, Mondial Relay, SF Express
 * and others.
 * What it is not: no carrier lookup and no provider I/O. The caller passes an
 * already-normalized number; anything else fails the digits-only shape test.
 */

/**
 * 11 digits and a modulo-10 check digit: weights 3, 1, 3, … from the right,
 * plus one (paketda.de's "Paket-Prüfziffern"; GLS ShipIT answers a 12-digit
 * number with its first 11 digits). An 11-digit number is the same parcel
 * number without its check digit and has nothing to verify.
 */
export function isValidGlsParcelNumber(value: string): boolean {
  if (!/^\d{12}$/.test(value)) return false;
  const sum = [...value.slice(0, 11)].reverse().reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 3 : 1), 1);
  return (10 - (sum % 10)) % 10 === Number(value[11]);
}

// The barcode GLS Italy's label service prints: the sending depot's code, a letter then a
// letter or digit, the nine-digit shipment number, the shipment's parcel count in two digits
// and its parcel type in one, then the destination depot's code.
const GLS_ITALY_LABEL = /^([A-Z][A-Z0-9]\d{9})(?!00)\d{3}[A-Z][A-Z0-9]$/;

/**
 * The national shipment number a GLS Italy label's barcode starts with, which GLS Italy's
 * tracker knows, or null. Chinese forwarders' numbers share the shape, so detection leaves it
 * to a provider's name. The caller passes an already-normalized number.
 */
export function glsItalyLabelShipment(value: string): string | null {
  return GLS_ITALY_LABEL.exec(value)?.[1] ?? null;
}
