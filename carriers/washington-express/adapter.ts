import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Washington Express's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'washington-express', provider: 'Washington Express', account: 'wex' };

// No recognition: no detection rule offers Washington Express for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
