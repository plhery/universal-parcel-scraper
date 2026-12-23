import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { replacesCainiaoPlaceholder } from '../aliexpress/app.js';
import { cainiaoEnglish } from '../aliexpress/language.js';
import { imileCode, imileEnglish } from './language.js';
import { IMILE_SUPPORT, RECEIVER_TYPE } from './status.js';
import { IMILE_AT_STATION, imileDisplayWording, withoutContacts, withoutOperator } from './wording.js';

// A row stored with iMile's brackets in its wording is the scan shown without them, a delivery
// stored without the receiver type that names its place is the delivery shown with it, a hub's
// handling scan stored with its operator's name is the scan shown without it, and a scan stored
// with iMile's support footer is the scan shown without it. One stored without the driver's phone
// is the scan shown with it. The end of an attempt stored after a round that never reached the parcel is
// the same scan shown as the parcel back at the station. A scan worded for a reader of another
// language is its English sentence, with or without the full stop that closes it: iMile's own sentence under
// iMile's code, Cainiao's under the action code of a scan of Cainiao's leg.
const AT_STATION = IMILE_AT_STATION.replace(/\.$/, '').toLowerCase();
const ATTEMPT_END = /^delivery attempt (?:finished|failure),\s*return to local logistics company warehouse$/;
const english = (scan: SameInstantScan) => (imileCode(scan.providerCode) ? imileEnglish(scan.description)
  : cainiaoEnglish(scan.providerCode, scan.description)) ?? scan.description;
const wording = (scan: SameInstantScan) => imileDisplayWording(withoutContacts(withoutOperator(english(scan)))
  .replace(IMILE_SUPPORT, ''), scan.location)
  .replace(RECEIVER_TYPE, '')
  .replace(/\s+([,，;；.。])/g, '$1').replace(/\s+/g, ' ').trim().replace(/[.。]$/u, '').toLowerCase()
  .replace(ATTEMPT_END, AT_STATION);

/**
 * One scan read twice: the same wording and place, and codes that agree when both carry one. A
 * delivery read without its station is the one stored with it: the station is the courier's depot.
 */
function sameScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return wording(incoming) !== '' && wording(incoming) === wording(stored)
    && (incoming.location.trim() === stored.location.trim() || incoming.stage === 'delivered' && !incoming.location.trim())
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

// iMile's wall clocks state no zone, so a scan a better deduced zone re-dates
// takes over its row by wall clock. A Cainiao scan stored with Cainiao's
// placeholder wording keeps its row once worded as its step.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'imile', storedSources: ['imile'], requireProviderCode: false,
  matchEachScan: true, matches: (incoming, stored) => sameScan(incoming, stored) || replacesCainiaoPlaceholder(incoming, stored),
  matchWallClock: true,
};
