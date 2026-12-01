import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Distribution Solution's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'distribution-solution', provider: 'Distribution Solution', account: 'distributionsolution' };

// No recognition: no detection rule offers Distribution Solution for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
