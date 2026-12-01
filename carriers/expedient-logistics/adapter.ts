import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Expedient Logistics's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'expedient-logistics', provider: 'Expedient Logistics', account: 'expedient' };

// No recognition: no detection rule offers Expedient Logistics for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
