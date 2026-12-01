import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Nale Logistics & Expedite's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'nale-logistics-and-expedite', provider: 'Nale Logistics & Expedite', account: 'nale' };

// No recognition: no detection rule offers Nale Logistics & Expedite for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
