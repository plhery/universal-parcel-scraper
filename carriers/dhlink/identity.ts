import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { countryCode } from '../../core/time/index.js';
import { dhlinkPlace, dhlinkTown, dhlinkWithoutTown } from './parser.js';
import { CLEARED_SHOWN, dhlinkEnglish, dhlinkWording, IMPORT_CLEARED, NEXT_HUB_WORDS } from './status.js';

const wording = (scan: SameInstantScan) => scan.description.replace(/\s+/g, ' ').trim().toLowerCase();

/** A scan without its postcodes and the contact or signature details after its words, which a stored row can lack. */
const bare = (scan: SameInstantScan): SameInstantScan =>
  ({ ...scan, description: dhlinkWording(scan.description) || scan.description, location: dhlinkTown(scan.location) });

/** One scan read twice: the same wording and place, and codes that agree when both carry one. */
function sameScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return wording(incoming) !== '' && wording(incoming) === wording(stored)
    && incoming.location.trim() === stored.location.trim()
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/** DHLink's nodes a partner's own row of the scan can word instead: the round's and the delivery's. */
const PARTNER_NODES = new Set(['DE001', 'DE002']);

/** The round's words, as DHLink gives them to GOFO's truck between two hubs too. */
const ROUND_WORDS = /^out for delivery\.?$/i;

/** The row's own clock at the end of a node's wording ("Shipment has delivered at 2026-01-02 03:04:05"). */
const STATED_CLOCK = / at \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

// DHLink's wall clocks state no zone, so a scan a better deduced zone re-dates
// takes over its row by wall clock. A node stored with its row's clock at the
// end of its wording keeps its row once worded without it, and one stored in
// Chinese once shown in English. A row stored with the destination country, or
// a placeholder such as "SYSTEM, US", as its place keeps its row once shown
// without a place, and one stored with a forwarder's name beside its town
// once shown with the town alone. A partner's scan stored with its place's
// town and state before its wording keeps its row once worded without them, and
// one stored without its postcodes or contact and signature details once shown with them.
// A node of the round or the delivery keeps its row once shown in the partner's own words, and
// GOFO's truck between two hubs, stored as the round, once shown as the truck it is. An import clearance in China
// keeps its row once shown as a clearance alone.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'dhlink', storedSources: ['dhlink'], requireProviderCode: false,
  matchEachScan: true,
  matches: (read, kept) => {
    const [incoming, stored] = [bare(read), bare(kept)];
    return sameScan(incoming, stored)
      || (!!incoming.providerCode && PARTNER_NODES.has(incoming.providerCode) && incoming.providerCode === stored.providerCode)
      || (incoming.description === NEXT_HUB_WORDS && ROUND_WORDS.test(stored.description) && sameScan(incoming, { ...stored, description: NEXT_HUB_WORDS }))
      || (incoming.description === CLEARED_SHOWN && IMPORT_CLEARED.test(stored.description) && sameScan(incoming, { ...stored, description: CLEARED_SHOWN }))
      || (STATED_CLOCK.test(wording(stored)) && sameScan(incoming, { ...stored, description: wording(stored).replace(STATED_CLOCK, '') }))
      || sameScan(incoming, { ...stored, description: dhlinkEnglish(stored.description) ?? '' })
      || sameScan(incoming, { ...stored, description: dhlinkWithoutTown(stored.description, stored.location) })
      || (!incoming.location.trim() && (countryCode(stored.location.trim()) !== null || !dhlinkPlace(stored.location))
        && sameScan(incoming, { ...stored, location: '' }))
      || (!!incoming.location.trim() && dhlinkPlace(stored.location) === incoming.location.trim()
        && sameScan(incoming, { ...stored, location: incoming.location }));
  },
  matchWallClock: true,
};
