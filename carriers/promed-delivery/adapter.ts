import { ecourierAdapter, type EcourierTenant } from './ecourier.js';

/** ProMed Delivery's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'promed-delivery', provider: 'ProMed Delivery', account: 'promeddel' };

// No recognition: no detection rule offers ProMed Delivery for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
