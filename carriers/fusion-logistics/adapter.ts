import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Fusion Logistics's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'fusion-logistics', provider: 'Fusion Logistics', account: 'fusion' };

// No recognition: no detection rule offers Fusion Logistics for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
