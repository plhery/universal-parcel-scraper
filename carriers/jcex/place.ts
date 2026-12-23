// A US place as JCEX writes the delivering partner's scans: the town, state and postcode with the offset
// of the place's clock after them, "TOWN;ST;00000;-05:00", the town or postcode at times left empty.
export const OFFSET_PLACE = /^([^;]{0,80});([A-Z]{2});([^;]{0,12});([+-]\d{2}:\d{2})$/;
// Hong Kong's airport as JCEX's flight rows misspell it.
const MISSPELT_HONG_KONG = /^HONGKONGN$/;
const POSTCODE = /^\d{4,6}(?:-\d{4})?$/;

/**
 * A place as JCEX writes it, "TOWN,TOWN,FR,00000" or "TOWN, ST 00000", each part once and its
 * postcode a part of its own; its full-width commas ("TOWN，ST，00000") are commas. A place written
 * with its offset reads as its town, its state, its postcode and the US.
 */
export function shownPlace(location: string): string {
  if (MISSPELT_HONG_KONG.test(location)) return 'HONGKONG';
  const written = OFFSET_PLACE.exec(location);
  if (written) return [written[1]!.trim(), written[2], written[3]!.trim(), 'US'].filter(Boolean).join(', ');
  const parts: string[] = [];
  for (const part of location.replace(/\s+(\d{4,6}(?:-\d{4})?)(?=\s*(?:[,\uFF0C]|$))/gu, ',$1').split(/[,\uFF0C]/u).map((raw) => raw.trim())) {
    if (part && part.toUpperCase() !== parts.at(-1)?.toUpperCase()) parts.push(part);
  }
  return parts.join(', ');
}

/** A place as it is shown, without its postcode: what settles a row's clock, and what two rows of one scan share. */
export const jcexPlace = (shown: string): string => shown.split(', ').filter((part) => !POSTCODE.test(part)).join(', ');
