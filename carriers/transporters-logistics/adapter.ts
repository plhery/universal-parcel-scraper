import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Transporters Logistics's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'transporters-logistics', provider: 'Transporters Logistics', account: 'translog' };

// No recognition: no detection rule offers Transporters Logistics for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
