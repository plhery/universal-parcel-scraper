import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { API_LABELS } from '../dpd/status.js';
import { TRACKER_WORDINGS } from './status.js';

const wording = (scan: SameInstantScan) => scan.description.replace(/\s+/g, ' ').trim().toLowerCase();

/** One scan read twice: the same wording and place, and codes that agree when both carry one. */
function sameScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return wording(incoming) !== '' && wording(incoming) === wording(stored)
    && incoming.location.trim() === stored.location.trim()
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * One scan in Jadlog's tracker and in the answer of the DPD group's guest service: the tracker dates it to
 * the minute in Portuguese, the service to the second under DPD's code, both without a place.
 */
function groupCopy(site: SameInstantScan, group: SameInstantScan): boolean {
  return !site.providerCode && Object.hasOwn(API_LABELS, group.providerCode) && !site.location.trim() && !group.location.trim()
    && site.stage !== '' && site.stage === group.stage;
}

/**
 * A scan of the group's guest service that an earlier release stored under DPD's English label and a
 * later one reads in the tracker's wording (`TRACKER_WORDINGS`): the same code, both without a place.
 */
function relabelled(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const code = incoming.providerCode;
  return Object.hasOwn(TRACKER_WORDINGS, code) && stored.providerCode === code && Object.hasOwn(API_LABELS, code)
    && wording(incoming) === TRACKER_WORDINGS[code]!.toLowerCase() && wording(stored) === API_LABELS[code]!.toLowerCase()
    && !incoming.location.trim() && !stored.location.trim();
}

/**
 * Jadlog's lookups read its tracker and, when it does not answer, the group's guest service. A scan from
 * one and the other's copy of it, less than a minute apart with the same stage, are one, and so is a
 * group scan read in DPD's English and then in the tracker's wording.
 */
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'jadlog', storedSources: ['jadlog'], requireProviderCode: false, matchEachScan: true, matchWithinMinute: true,
  matches: (incoming, stored) => sameScan(incoming, stored) || groupCopy(incoming, stored) || groupCopy(stored, incoming)
    || relabelled(incoming, stored),
};
