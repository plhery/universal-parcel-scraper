import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation } from '../../core/catalog/locationIdentity.js';
import { dpdFranceFrench, dpdFranceWording } from './language.js';
import { comparableText } from './status.js';

/** Whether a row's location cell states the delivery instead of a depot: "Livré au destinataire". */
export function isDeliveryStatusCell(location: string): boolean {
  return comparableText(location) === 'livre au destinataire';
}

// A row worded for a reader of another language reads as its French (`dpdFranceWorded`), and one stored as the page
// wrote it as the adapter shows it.
function inFrench(scan: SameInstantScan): SameInstantScan {
  return { ...scan, description: dpdFranceFrench(scan.description) ?? dpdFranceWording(scan.description.trim()) };
}

/** One row in other words, read by a reader of another language or before its words were cleaned: the same French sentence and place. */
function otherWords(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = (scan: SameInstantScan) => comparableText(scan.description);
  return wording(incoming) !== '' && wording(incoming) !== wording(stored)
    && wording(inFrench(incoming)) === wording(inFrench(stored)) && incoming.location.trim() === stored.location.trim();
}

// Scans stored with that status as their location lose it and keep their row, and a row read in
// one language takes over the row stored in the other.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'dpd-fr', storedSources: ['dpd-fr'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => matchesDroppedLocation(inFrench(incoming), inFrench(stored), isDeliveryStatusCell)
    || otherWords(incoming, stored),
};
