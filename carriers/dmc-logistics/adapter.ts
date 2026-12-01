import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** DMC Logistics's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'dmc-logistics', provider: 'DMC Logistics', account: 'dmc' };

// No recognition: no detection rule offers DMC Logistics for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
