import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesRereadLocation } from '../../core/catalog/locationIdentity.js';

/**
 * A depot's locality without the "PLAT" NACEX writes before a platform's town, cut to twelve
 * letters: "PLATMADRID" is its Madrid platform, "PLATJAEN" Jaén's. A beach town ("PLATJA D ARO")
 * keeps its name.
 */
export function nacexPlace(locality: string): string {
  return locality.replace(/^PLAT ?(?!JA\b)(?=\p{Lu}{3})/u, '');
}

/** A scan whose note follows its label in brackets, "Ausente (CERRADO)", stored as the label alone. */
function gainsNote(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const label = incoming.description.replace(/ \(.*\)$/, '');
  return label !== incoming.description && label === stored.description.trim()
    && incoming.stage === stored.stage && incoming.location.trim() === stored.location.trim();
}

// A platform's scan stored under the name with "PLAT" keeps its row, and so does a scan stored
// without its note: NACEX dates most scans by their day alone.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'nacex', storedSources: ['nacex'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => matchesRereadLocation(incoming, stored, nacexPlace) || gainsNote(incoming, stored),
};
