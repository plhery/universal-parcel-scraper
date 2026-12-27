import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { paackScan, storedStep } from './status.js';

/** The words the adapter writes for a step, without the reason after them. */
const words = (description: string) => description.replace(/ \([^()]*\)$/, '').trim().toLowerCase();
/** The same for a row stored in Paack's own label, as a provider relays it. */
const storedWords = (description: string) => words(paackScan(description)?.wording ?? description);
/** A day without the parcel and a delivery day moved were stored as another registration. */
const ONCE_REGISTERED = new Set(['not received from retailer', 'delivery rescheduled']);
/** A wrong address, an unpaid delivery and a corrected slot were stored as "Shipment exception". */
const ONCE_EXCEPTIONS = new Set(['delivery issue', 'shipment registered', 'delivery rescheduled']);

// A failed step stored without its reason, or from a provider's copy, keeps its row when the reason comes, and so does a
// step stored as "Shipment update" beside a label the map has learned since.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'paack', storedSources: ['paack', 'unknown'], requireProviderCode: false, matchEachScan: true,
  matches: (incoming, stored) => words(incoming.description) === storedWords(stored.description)
    || (ONCE_REGISTERED.has(words(incoming.description)) && storedWords(stored.description) === 'shipment registered')
    || (stored.description === 'Shipment exception' && ONCE_EXCEPTIONS.has(words(incoming.description)))
    || (stored.description === 'Shipment update' && storedStep(stored.providerCode) === incoming.description),
};
