import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Direct Rush's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'direct-rush', provider: 'Direct Rush', account: 'directrush' };

// No recognition: no detection rule offers Direct Rush for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
