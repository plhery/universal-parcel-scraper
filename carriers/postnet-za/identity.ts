import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

const REPEATED = /^(.+?)\s*\((.+)\)$/su;
const bare = (text: string): string => text.trim().replace(/[.!。]+$/u, '').trim().toLowerCase();

/**
 * The name an event repeats in brackets as its detail, whatever the detail's capitals and closing full stop:
 * "Out For Delivery (Out For Delivery)", "Shipment delivered to Example Person(Shipment delivered to Example Person.)".
 */
export function repeatedName(said: string): string | undefined {
  const [, name, detail] = REPEATED.exec(said.trim()) ?? [];
  return name !== undefined && bare(name) === bare(detail!) ? name : undefined;
}

// A row stored with its name repeated in brackets keeps its row once the adapter reads the name once, at the same
// instant and place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'postnet-za', storedSources: ['postnet-za'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => repeatedName(stored.description) === incoming.description.trim()
    && stored.location.trim() === incoming.location.trim(),
};
