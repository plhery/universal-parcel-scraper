import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Dedicated Logistic Solutions's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'dedicated-logistic-solutions', provider: 'Dedicated Logistic Solutions', account: 'dlsokc' };

// No recognition: no detection rule offers Dedicated Logistic Solutions for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
