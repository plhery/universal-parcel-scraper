import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Expak Logistics's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'expak-logistics', provider: 'Expak Logistics', account: 'expak' };

// No recognition: no detection rule offers Expak Logistics for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
