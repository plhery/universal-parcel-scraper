import type { CarrierResult } from '../../core/result/index.js';
import { normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiTenant } from './hualei.js';
import { gzylStage, PLACED_WORDINGS, TOWN } from './status.js';
import { hualeiScanText, hualeiShownPlace, hualeiWholeText } from './text.js';

export const PROVIDER = 'GZYL';
export const GZYL_ORIGIN = 'http://134.175.243.207:8082';

/**
 * GZYL writes the town of a sorting centre, or of the parcel's way, after some
 * wordings ("Leaving the sorting center Town") and leaves the row's place
 * empty. The town becomes the place, so a wording reads the same for every
 * town; other rows stay whole. A postcode beside the town, before it as in
 * "Delivered 00000 Town" or after it, is a part of the place of its own.
 */
export function splitGzylRow(content: string, location: string): { content: string; location: string } {
  const text = hualeiScanText(content);
  for (const wording of PLACED_WORDINGS) {
    if (text.slice(0, wording.length + 1).toLowerCase() !== `${wording.toLowerCase()} `) continue;
    const town = text.slice(wording.length + 1);
    if (!TOWN.test(town)) break;
    const own = location.trim();
    const place = hualeiShownPlace(hualeiWholeText(content).slice(wording.length)) || town;
    return { content: text.slice(0, wording.length), location: own && own.toLowerCase() !== town.toLowerCase() ? `${place}, ${own}` : place };
  }
  return { content, location };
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
