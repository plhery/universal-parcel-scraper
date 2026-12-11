import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { azulCargoTitle } from './place.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('pt-BR');

// A release that reads the airport after a scan's wording as its terminal gives the row that place: the row stored
// without a place, the airport still in its wording, is that scan.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'azul-cargo', storedSources: ['azul-cargo'], requireProviderCode: false, matchEachScan: true,
  matches(incoming, stored) {
    const wording = normalized(incoming.description);
    const location = incoming.location.trim();
    if (!wording) return false;
    if (wording === normalized(stored.description)) return location === stored.location.trim();
    if (!location || stored.location.trim()) return false;
    const read = azulCargoTitle(stored.description.trim());
    return read.location === location && normalized(read.wording) === wording;
  },
};
