/**
 * A Pošta bez hranic package number as its tracker finds it: the client's id in digits, a hyphen and
 * the shipper's own reference. The tracker's form asks for "[number]-[number]" in at most twenty
 * characters and matches it whole, letters in either case: without the hyphen the digits do not say
 * where the client's id ends.
 */
export const POSTA_BEZ_HRANIC_REFERENCE = /^\d{3,5}-[A-Z0-9]{3,15}$/;
export const POSTA_BEZ_HRANIC_MAX_LENGTH = 20;

// A dash typed or pasted from a document, such as an en dash, is the number's hyphen.
const DASHES = /[‐-―−]/g;

/** The number uppercased, without spaces and with its one hyphen, as the tracker takes it. */
export function postaBezHranicReference(raw: string): string | undefined {
  if (typeof raw !== 'string' || raw.length > 64) return undefined;
  const reference = raw.replace(/\s/g, '').replace(DASHES, '-').toUpperCase();
  return reference.length <= POSTA_BEZ_HRANIC_MAX_LENGTH && POSTA_BEZ_HRANIC_REFERENCE.test(reference) ? reference : undefined;
}
