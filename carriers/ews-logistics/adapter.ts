import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** EWS Logistics's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'ews-logistics', provider: 'EWS Logistics', account: 'ews' };

// No recognition: no detection rule offers EWS Logistics for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
