import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { paackScan } from './status.js';

/** The words the adapter writes for a step, without the reason after them. */
const words = (description: string) => description.replace(/ \([^()]*\)$/, '').trim().toLowerCase();
/** The same for a row stored in Paack's own label, as a provider relays it. */
const storedWords = (description: string) => words(paackScan(description)?.wording ?? description);
/** A wrong address, an unpaid delivery and a corrected slot were stored as "Shipment exception". */
const ONCE_EXCEPTIONS = new Set(['delivery issue', 'shipment registered', 'delivery rescheduled']);

// A failed step stored without its reason, or from a provider's copy, keeps its row when the reason comes.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'paack', storedSources: ['paack', 'unknown'], requireProviderCode: false, matchEachScan: true,
  matches: (incoming, stored) => words(incoming.description) === storedWords(stored.description)
    || (stored.description === 'Shipment exception' && ONCE_EXCEPTIONS.has(words(incoming.description))),
};
