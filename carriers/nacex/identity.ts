import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesRereadLocation } from '../../core/catalog/locationIdentity.js';

// Towns whose name NACEX cuts short, in whole.
const CUT_SHORT: Readonly<Record<string, string>> = {
  BARCELON: 'BARCELONA', 'PAÇOS DE FERREI': 'PAÇOS DE FERREIRA', 'VIANA DO CASTEL': 'VIANA DO CASTELO',
};

/**
 * A depot's town: its locality without the "PLAT" NACEX writes before a platform's, "PLATMADRID", "PLAT.PORTO" or
 * "PLAT. VALENCIA", and with the letters cut off its end. A beach town ("PLATJA D ARO") keeps its name.
 */
export function nacexPlace(locality: string): string {
  const town = locality.replace(/^PLAT(?:\. ?| ?(?!JA\b))(?=\p{Lu}{3})/u, '');
  return CUT_SHORT[town] ?? town;
}

/** A scan's wording as it now reads: a delivery was once stored in English, and a note with the empty brackets of a link. */
const reworded = (description: string): string =>
  description.trim() === 'Delivered' ? 'Entregado' : description.replace(/\s*\(\s*\)\)$/, ')');

/** A scan whose note follows its label in brackets, "Ausente (CERRADO)", stored as the label alone. */
function gainsNote(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const label = incoming.description.replace(/ \(.*\)$/, '');
  return label !== incoming.description && label === stored.description.trim()
    && incoming.stage === stored.stage && incoming.location.trim() === stored.location.trim();
}

// A platform's scan stored under the name with "PLAT" or a name cut short keeps its row, and so does a scan stored
// without its note or in the wording it once had: NACEX dates most scans by their day alone.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'nacex', storedSources: ['nacex'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => {
    const saved = { ...stored, description: reworded(stored.description) };
    return matchesRereadLocation(incoming, saved, nacexPlace) || gainsNote(incoming, saved)
      || (saved.description !== stored.description && incoming.description === saved.description
        && incoming.stage === saved.stage && incoming.location.trim() === saved.location.trim());
  },
};
