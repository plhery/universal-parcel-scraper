import type { CarrierResult } from '../../core/result/index.js';
import { normalizeDispatchScienceNumber, parseDispatchScience, type DispatchScienceTenant } from './dispatchscience.js';

/** Délivro's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'delivro', provider: 'Délivro', host: 'delivro.dsapp.io' };

/** A number for Délivro's tracker: letters and digits, in capitals, with at least one digit. */
export function normalizeDelivroNumber(raw: string): string {
  return normalizeDispatchScienceNumber(raw, TENANT.provider);
}

/** The reply of `delivro.dsapp.io/api/v1/orders/tracking/{number}`, read as the platform's. */
export function parseDelivro(payload: unknown, raw: string): CarrierResult {
  return parseDispatchScience(payload, raw, TENANT);
}
