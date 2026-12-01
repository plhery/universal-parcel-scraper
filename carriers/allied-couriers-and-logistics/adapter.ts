import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Allied Couriers & Logistics's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'allied-couriers-and-logistics', provider: 'Allied Couriers & Logistics', account: 'allied' };

// No recognition: no detection rule offers Allied Couriers & Logistics for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
