import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { cainiaoEnglish } from './language.js';
import { placedWording } from './place.js';
import { cainiaoActionCode, cainiaoActionStage } from './status.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');

/**
 * A scan stored with Cainiao's placeholder wording, "Carrier update", and now
 * worded as its step: the same action code and place.
 */
export function replacesCainiaoPlaceholder(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const code = cainiaoActionCode(incoming.providerCode);
  return code !== '' && code === cainiaoActionCode(stored.providerCode)
    && normalized(stored.description) === 'carrier update'
    && !['', 'carrier update'].includes(normalized(incoming.description))
    && normalized(incoming.location) === normalized(stored.location);
}

// A scan's English: the adapter words standard steps for a reader of another language (`cainiaoWorded`).
const english = ({ providerCode, description }: SameInstantScan) => normalized(cainiaoEnglish(providerCode, description) ?? description);

/** One step worded in two languages, read on two lookups by readers of each: the same code, English sentence and place. */
function otherLanguage(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const code = cainiaoActionCode(incoming.providerCode);
  return code !== '' && code === cainiaoActionCode(stored.providerCode)
    && normalized(incoming.description) !== normalized(stored.description)
    && english(incoming) === english(stored)
    && normalized(incoming.location) === normalized(stored.location);
}

/** A failed round stored without its reason, and now worded with it: "Delivery Failed: Recipient not at home". */
function givesReason(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const code = cainiaoActionCode(incoming.providerCode);
  return code !== '' && code === cainiaoActionCode(stored.providerCode)
    && ['delivery failed', 'delivery attempt unsuccessful'].includes(normalized(stored.description))
    && normalized(incoming.description).startsWith(`${normalized(stored.description)}: `)
    && normalized(incoming.location) === normalized(stored.location);
}

// A scan stored while its town was still part of the wording, "[Bordeaux] Out for
// delivery" or "[USA,Example City] Arrived" without a location, is the same scan as
// "Out for delivery" in Bordeaux or "Arrived" at "Example City, USA". One stored with
// the town left unfilled, "[{}] Arrived", is "Arrived" with no place, and one stored
// with the placeholder is the same scan worded as its step. One worded for a reader of
// another language is the same step (`otherLanguage`), and a failed round stored without
// its reason is the one now worded with it (`givesReason`).
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'aliexpress', storedSources: ['aliexpress'], requireProviderCode: false,
  matchEachScan: true,
  matches(incoming, stored) {
    const wording = normalized(incoming.description);
    const location = normalized(incoming.location);
    const moved = placedWording(stored.description, new Set());
    const movedLocation = !normalized(stored.location) && (location
      ? normalized(stored.description) === `[${location}] ${wording}`
        || (normalized(moved.location) === location && normalized(moved.description) === wording)
      : Boolean(moved.original) && !moved.location && normalized(moved.description) === wording);
    if (replacesCainiaoPlaceholder(incoming, stored)) return true;
    if (!wording || ['', 'unknown'].includes(incoming.stage)) return false;
    if (otherLanguage(incoming, stored) || givesReason(incoming, stored)) return true;
    if (incoming.stage === stored.stage) return movedLocation;

    // Correct only the old adapter's coarse stages, with the same action,
    // wording and place. The consumer also requires a unique same-time match.
    const code = cainiaoActionCode(incoming.providerCode);
    if (!code || code !== cainiaoActionCode(stored.providerCode)
      || incoming.stage !== cainiaoActionStage(code)) return false;
    const correction = (['customs', 'accepted'].includes(incoming.stage) && stored.stage === 'in_transit')
      || (incoming.stage === 'in_transit' && stored.stage === 'customs' && code === 'CC_EX_START')
      || (incoming.stage === 'ready_for_pickup' && stored.stage === 'out_for_delivery')
      || (incoming.stage === 'out_for_delivery' && stored.stage === 'ready_for_pickup');
    return correction && (movedLocation || (wording === normalized(stored.description)
      && location === normalized(stored.location)));
  },
};
