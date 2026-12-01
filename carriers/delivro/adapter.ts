import {
  dispatchScienceAdapter, dispatchScienceLookupUrl, dispatchSciencePageUrl, DispatchScienceTracker, type DispatchScienceOptions,
} from './dispatchscience.js';
import { TENANT } from './parser.js';

export { normalizeDelivroNumber, parseDelivro } from './parser.js';

/** Délivro's host on Dispatch Science, which serves its tracking page and the tracker the page's script asks. */
export const DELIVRO_HOST = `https://${TENANT.host}`;

/** The tracker's address for one order id, as the page's script builds it. */
export function delivroLookupUrl(number: string): string {
  return dispatchScienceLookupUrl(number, TENANT);
}

/** The tracking page for one order id, which makes the lookup. */
export function delivroPageUrl(number: string): string {
  return dispatchSciencePageUrl(number, TENANT);
}

/** Délivro's tracker on the platform. */
export class DelivroTracker extends DispatchScienceTracker {
  constructor(options: DispatchScienceOptions = {}) {
    super(TENANT, options);
  }
}

export const adapter = dispatchScienceAdapter(TENANT);
