import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

const same = (left: string, right: string) => left.replace(/\s+/g, ' ').trim().toLowerCase() === right.replace(/\s+/g, ' ').trim().toLowerCase();

// Every row carries its event code. A code new to the map has its wording cut short and often no stage ("Entrega" for
// "Entrega A Operador Logístico"): once mapped, the scan shows its whole wording and stage, and keeps the row stored
// under its code at the same instant and place. A place read otherwise keeps the row with the same words.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'paquetexpress', storedSources: ['paquetexpress'], requireProviderCode: true, matchEachScan: true, matchWallClock: true,
  matches: (incoming, stored) => same(incoming.location, stored.location) || same(incoming.description, stored.description),
};
