import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { INSTRUCTION } from './status.js';

// GLS sends codes and the words are ours, so a scan in other words is the row its time and code name. An instruction
// was stored as the depot receipt its status code (`REC`) names.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'gls-fr', storedSources: ['gls-fr'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => incoming.providerCode !== ''
    && (incoming.providerCode === stored.providerCode || (incoming.providerCode === INSTRUCTION && stored.providerCode === 'REC')),
};
