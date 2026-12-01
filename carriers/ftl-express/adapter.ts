import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** FTL Express's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'ftl-express', provider: 'FTL Express', account: 'ftl' };

// No recognition: no detection rule offers FTL Express for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
