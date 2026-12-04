// The page takes any path segment; taken here as one id of 4 to 64 letters, digits and hyphens with a digit.
const ID = /^(?=[A-Za-z-]*\d)[A-Za-z0-9-]{4,64}$/;
// The page's form asks for a tracking code, which Senpex's documentation shows in lower-case letters and digits. Its
// other ids are an upper-case GUID, often followed by the digits of a time. The library hands adapters numbers in
// capitals without hyphens, so a code goes back to lower case and a GUID gets its hyphens back.
export const SENPEX_GUID = /^([0-9A-F]{8})([0-9A-F]{4})([0-9A-F]{4})([0-9A-F]{4})([0-9A-F]{12}\d{0,20})$/;

export const squeezeSenpexId = (value: string) => value.toUpperCase().replace(/[\s-]+/gu, '');

/** A Senpex tracking id as its link's path holds it: a GUID in capitals with its hyphens, else in lower case; null for anything else. */
export function senpexId(raw: string): string | null {
  const id = typeof raw === 'string' && raw.length <= 80 ? raw.trim() : '';
  if (!ID.test(id)) return null;
  const guid = SENPEX_GUID.exec(squeezeSenpexId(id));
  return guid ? guid.slice(1).join('-') : id.toLowerCase();
}
