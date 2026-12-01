import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Capitol Express & Warehousing's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'capitol-express-and-warehousing', provider: 'Capitol Express & Warehousing', account: 'capitolexpress' };

// No recognition: no detection rule offers Capitol Express & Warehousing for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
