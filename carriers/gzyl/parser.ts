import type { CarrierResult } from '../../core/result/index.js';
import { normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiTenant } from './hualei.js';
import { gzylStage, namesTown, PLACED_WORDINGS, saysOutcome } from './status.js';
import { hualeiScanText, hualeiShownPlace, hualeiWholeText } from './text.js';

export const PROVIDER = 'GZYL';
export const GZYL_ORIGIN = 'http://134.175.243.207:8082';

// The city a row names in brackets after its wording, square or full-width: "… is ready to be sent [Los Angeles]",
// "Departure【LA International Airport】". A Chinese wording keeps its own, by which GZYL's map tells it.
const BRACKETED = /^([^\p{Script=Han}]*[^\p{Script=Han}\s]) ?(?:\[([^[\]]*\p{L}[^[\]]*)\]|【([^【】]*\p{L}[^【】]*)】)$/u;

/**
 * A row's wording without the town a script of this platform writes after it, which becomes its place, so a
 * wording reads the same for every town; other rows stay whole. A postcode beside the town, before it as in
 * "Delivered 00000 Town" or after it, is a part of the place of its own. A town of nothing but question
 * marks, letters the platform lost, is left out.
 */
export function splitPlacedRow(wordings: readonly string[], content: string, location: string): { content: string; location: string } {
  const text = hualeiScanText(content);
  const own = location.trim();
  const wording = wordings.find((known) => `${text.toLowerCase()} `.startsWith(`${known.toLowerCase()} `));
  if (!wording) return { content, location };
  const town = text.slice(wording.length).replace(/^[\s-]+|[\s-]+$/g, '');
  if (town && !namesTown(town)) return { content, location };
  const named = hualeiShownPlace(hualeiWholeText(content).slice(wording.length)) || town;
  const place = (/\p{L}/u.test(named) ? named : named.replace(/\?/g, '')).replace(/^[\s-]+|[\s-]+$/g, '');
  return { content: text.slice(0, wording.length), location: own && own.toLowerCase() !== town.toLowerCase() ? [place, own].filter(Boolean).join(', ') : place };
}

/**
 * GZYL writes the town of a sorting centre, or of the parcel's way, after some wordings ("Leaving the
 * sorting center Town"), and the city of a processing centre in brackets after others, and leaves the
 * row's place empty: the town or city is the place.
 */
export function splitGzylRow(content: string, location: string): { content: string; location: string } {
  const bracketed = location.trim() ? null : BRACKETED.exec(hualeiWholeText(content));
  if (!bracketed) return splitPlacedRow(PLACED_WORDINGS, content, location);
  const city = (bracketed[2] ?? bracketed[3]!).trim();
  return saysOutcome(city) ? { content, location } : { content: bracketed[1]!, location: city };
}

/**
 * GZYL's scripts end in a delivery row the platform writes in an evening batch, the day after the
 * script's last row and at Beijing's office hours whatever the destination: readers who got no
 * parcel marked it wrong, so it is held back with the rows written ahead. The rest of a script is
 * written at once, the order's registration with it, and no later scan followed one: every row of
 * that batch but the registration is held back too (`oneBatch`).
 */
export const GZYL: HualeiTenant = {
  carrier: 'gzyl', provider: PROVIDER, origin: GZYL_ORIGIN, stage: gzylStage, split: splitGzylRow, scriptedDelivery: true, oneBatch: true,
};

export const normalizeGzylNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);
/** The track interface's reply, or null when it holds no row for the number. */
export const parseGzylTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, GZYL, readAt);
export const parseGzylPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, GZYL, readAt);
