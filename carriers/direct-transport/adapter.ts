import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Direct Transport's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'direct-transport', provider: 'Direct Transport', account: 'directtransport', branches: ['dtseattle'] };

// No recognition: no detection rule offers Direct Transport for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
