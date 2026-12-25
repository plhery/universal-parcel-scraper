import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { jetspeedRow, type JetspeedRow } from './row.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');
const parts = (place: string) => normalized(place).split(', ');

/**
 * The policy of a site that writes JETSPEED's rows, `read` taking the place out of one. A row stored whole, its place
 * still in its words, is the scan shown now without it, at the same instant on the tracker's one clock. Its place is the
 * same town, however much of its address, state and country each has: the stored one, or the one the stored words name
 * when it has none ("About to be sent to the [Example] warehouse").
 */
export const jetspeedIdentityPolicy = (sourceCarrierId: string, read: (wording: string) => JetspeedRow = jetspeedRow): SameInstantIdentityPolicy => ({
  sourceCarrierId, storedSources: [sourceCarrierId], requireProviderCode: false, matchEachScan: true,
  matches(incoming, stored) {
    const wording = normalized(incoming.description);
    const row = read(stored.description.replace(/\s+/g, ' ').trim());
    if (!wording || (wording !== normalized(stored.description) && wording !== normalized(row.description))) return false;
    if (incoming.providerCode && stored.providerCode && incoming.providerCode !== stored.providerCode) return false;
    if (normalized(incoming.location) === normalized(stored.location)) return true;
    const town = parts(incoming.location)[0]!;
    // A hub stored as its bracket writes it, "Example Town CHN", is the town the row's words are read with now.
    const place = stored.description.includes(`[${stored.location}]`) ? row.location : stored.location.trim() || row.location;
    return town !== '' && parts(place ?? '').includes(town);
  },
});
