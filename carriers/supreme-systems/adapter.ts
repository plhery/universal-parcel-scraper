import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Supreme Systems's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'supreme-systems', provider: 'Supreme Systems', account: 'supreme' };

// No recognition: no detection rule offers Supreme Systems for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
