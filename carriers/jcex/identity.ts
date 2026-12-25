import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { jcexPlace, readerPlace, shownPlace } from './place.js';
import { jcexEnglish } from './status.js';
import { subStatusWords, withoutPartnerMark } from './wording.js';

const shownWords = (wording: string) => jcexEnglish(wording) ?? wording;
/** A scan's words for comparison: a row stored in both languages reads as the English shown for it. */
const wording = (scan: SameInstantScan) => shownWords(subStatusWords(withoutPartnerMark(scan.description.trim()))).replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * A scan's place for comparison: without its postcode, which a row stored earlier leaves out, or the
 * country after a state, and a delivering partner's place stored as JCEX writes it with its offset,
 * "TOWN;ST;;-05:00", read as "TOWN, ST, US". JCEX's own office, stored as written, is the country shown for it.
 */
const place = (scan: SameInstantScan): string => readerPlace(jcexPlace(shownPlace(scan.location.trim())), scan.description.trim()).replace(/^([A-Z]{2}), US$/, '$1');

/** One scan read twice: the same wording and place, and codes that agree when both carry one. */
function sameScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return wording(incoming) !== '' && wording(incoming) === wording(stored) && place(incoming) === place(stored)
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

// A partner's scan stored with its place as written takes the same scan read as a place over.
// JCEX lists a scan it relays a second time on Beijing's wall clock, and that
// copy goes once the scan it copies is listed. A copy stored before then under
// another offset shows, on Beijing's clock, the instant of the scan that comes
// later, which takes its row over.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'jcex', storedSources: ['jcex'], requireProviderCode: false, matchEachScan: true, matches: sameScan,
  relabelledFrom: 'Asia/Shanghai',
};
