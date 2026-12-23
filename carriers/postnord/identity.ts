import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');

/** Whether a scan's place is the carrier's own name, or "Ukendt" ("unknown" in Danish), which name no place. */
export function isPostnordPlacelessName(name: string): boolean {
  return ['postnord', 'ukendt'].includes(normalized(name));
}

const place = (scan: SameInstantScan) => (isPostnordPlacelessName(scan.location) ? '' : normalized(scan.location));

// One scan read twice keeps its code, wording and place, or loses a place that names none.
function matches(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return Boolean(incoming.providerCode) && incoming.providerCode === stored.providerCode
    && Boolean(normalized(incoming.description)) && normalized(incoming.description) === normalized(stored.description)
    && normalized(incoming.location) === place(stored);
}

// Relayed scans without a place, and a terminal's scans to the minute, were
// read as UTC until October 2026 and now show the wall clock of their country.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'postnord', storedSources: ['postnord'], requireProviderCode: true,
  matchEachScan: true, matches, relabelledFrom: 'UTC',
};
