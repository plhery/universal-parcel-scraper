import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Indy-Stealth Logistics's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'indy-stealth-logistics', provider: 'Indy-Stealth Logistics', account: 'indystealth' };

// No recognition: no detection rule offers Indy-Stealth Logistics for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
