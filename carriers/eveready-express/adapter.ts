import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Eveready Express's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'eveready-express', provider: 'Eveready Express', account: 'eveready' };

// No recognition: no detection rule offers Eveready Express for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
