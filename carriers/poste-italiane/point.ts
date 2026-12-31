/** A post office, a Punto Poste or a Kipoint in one line, as Poste's own scans and the providers that pass them on write it. */
import { clean } from '../../core/transport/index.js';

export const STREET_WORDS = "(?:VIA|VIALE|VICOLO|PIAZZA|PIAZZALE|PIAZZETTA|CORSO|LARGO|STRADA|LUNGOMARE|LUNGOTEVERE|CONTRADA|LOCALIT(?:À|A'?)|FRAZIONE|SALITA)(?=\\s|$)";

/** A point's line: its name and street, then its postcode, its town and the province, as "00000 EXAMPLE (XX)". */
const POINT = /^(.{3,120}?),?\s+(\d{5})\s+([A-ZÀ-Ý][A-ZÀ-Ý' .-]{1,40}?)\s+\(([A-Z]{2})\)\.?$/u;
const STREET_START = new RegExp(`\\s(?=${STREET_WORDS})`, 'gu');
/** A name cut inside its street, as "TABACCHERIA VIALE DELLA" would be of "VIALE DELLA STRADA 3". */
const CUT_SHORT = new RegExp(`(?:^|\\s)(?:DI|DEL|DELLA|DELLE|DEI|DEGLI|DELL'|${STREET_WORDS})$`, 'iu');

export interface PostePoint { postcode: string; town: string; province: string; /** Its name, its street, and its postcode and town, on a line each. */ lines: string }

/** The point a scan's place writes out, or null for any other place. */
export function postePoint(place: unknown): PostePoint | null {
  const [, head = '', postcode = '', town = '', province = ''] = POINT.exec(clean(place, 240)) ?? [];
  if (!head) return null;
  // The street follows the name with nothing between them: it starts at the last word that opens one.
  const start = [...head.matchAll(STREET_START)].map(({ index }) => index).reverse().find(index => !CUT_SHORT.test(head.slice(0, index)));
  const name = start === undefined ? [head] : [head.slice(0, start), head.slice(start + 1)];
  return { postcode, town, province, lines: [...name, `${postcode} ${town} (${province})`].join('\n') };
}

/** The point that holds a parcel, from the place a provider gives its waiting scan. */
export const posteItalianePoint = (_words: string, place: string): string => postePoint(place)?.lines ?? '';
