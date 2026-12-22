import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

/** The words the adapter writes for a step, without the reason after them. */
const words = (description: string) => description.replace(/ \([^()]*\)$/, '').trim().toLowerCase();
/** A wrong address, an unpaid delivery and a corrected slot were stored as "Shipment exception". */
const ONCE_EXCEPTIONS = new Set(['delivery issue', 'shipment registered', 'delivery rescheduled']);

// A failed step stored without its reason keeps its row when the reason comes.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'paack', storedSources: ['paack'], requireProviderCode: false, matchEachScan: true,
  matches: (incoming, stored) => words(incoming.description) === words(stored.description)
    || (stored.description === 'Shipment exception' && ONCE_EXCEPTIONS.has(words(incoming.description))),
};
