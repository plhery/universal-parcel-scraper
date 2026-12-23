import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation } from '../../core/catalog/locationIdentity.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { CHRONOPOST_SENTENCES, chronopostFrench, chronopostLabels } from './language.js';

// Office labels that name a Chronopost service, not where the scan happened:
// the shipper's labelling system on preparation scans, the notification
// service on SMS and e-mail notices, and the partner network abroad.
const SERVICES = new Set(['web services', "service d'avisage", 'chronopost networks']);

/** Whether an office label names one of Chronopost's services rather than a place. */
export function isChronopostService(label: string): boolean {
  return SERVICES.has(label.replace(/\s+/g, ' ').trim().replace(/’/g, "'").toLocaleLowerCase('fr-FR'));
}

// "Colis en cours de préparation chez l'expéditeur" (`DC`), in the languages the adapter words it in.
const PREPARATION = new Set(CHRONOPOST_SENTENCES.filter(({ code }) => code === 'DC').flatMap(({ fr, en }) => [fr, en]).map(normalizeStatusWording));

/**
 * Whether a scan's place names the sender rather than a place: the scan of a parcel the sender is still preparing is filed
 * under the sender's name or the site it booked on ("www.chronopost.fr"), unless Chronopost names a town of its own
 * ("EXAMPLE TOWN CHRONOPOST", "Example Town - FR").
 */
export function isChronopostSender(wording: string, place: string): boolean {
  return PREPARATION.has(normalizeStatusWording(wording.replace(/[‘’]/g, "'"))) && !/(?: CHRONOPOST| - [A-Z]{2}(?: \(depot \d+\))?)$/.test(place.trim());
}

// La Poste's event codes (ET1, MD1): Chronopost's own carry no digit after two letters.
const LA_POSTE_CODE = /^[A-Z]{2}\d$/;
const wording = (scan: SameInstantScan) => scan.description.replace(/\s+/g, ' ').trim().toLocaleLowerCase('fr-FR');

// Earlier releases read Chronopost's scans from La Poste's feed, which dates them to the
// minute under its own codes and names no office. Chronopost dates the same scan to the
// second, in the same words, and either map can stage it apart: a notice or an instruction
// keeps the stage before it. Only such a row, in the scan's words, matches.
function matchesLaPosteCopy(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return LA_POSTE_CODE.test(stored.providerCode) && !stored.location.trim() && !LA_POSTE_CODE.test(incoming.providerCode)
    && wording(incoming) !== '' && wording(incoming) === wording(stored);
}

// A scan worded for a reader of another language reads as its French (`chronopostWorded`), and one with
// Chronopost's comment in brackets as its label.
function inFrench(scan: SameInstantScan): SameInstantScan {
  return { ...scan, description: chronopostFrench(scan.providerCode, scan.description) ?? chronopostLabels(scan.description).at(-1)! };
}

/** One scan worded in two languages, read on two lookups by readers of each, or with and without its comment: the same code, French sentence and place. */
function otherLanguage(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return incoming.providerCode !== '' && incoming.providerCode === stored.providerCode && wording(incoming) !== wording(stored)
    && wording(inFrench(incoming)) === wording(inFrench(stored)) && incoming.location.trim() === stored.location.trim();
}

// A scan takes over, at its instant or less than a minute away, the row stored with a
// service or the sender as its location, the row stored from La Poste's feed, or the row stored in another language or without its comment.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'chronopost', storedSources: ['chronopost'], requireProviderCode: false,
  matchEachScan: true, matchWithinMinute: true,
  matches: (incoming, stored) => matchesDroppedLocation(inFrench(incoming), inFrench(stored),
    (label) => isChronopostService(label) || isChronopostSender(stored.description, label))
    || matchesLaPosteCopy(inFrench(incoming), inFrench(stored)) || otherLanguage(incoming, stored),
};
