import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** First Delivery & Logistics's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'first-delivery-and-logistics', provider: 'First Delivery & Logistics', account: 'firstdelivery' };

// No recognition: no detection rule offers First Delivery & Logistics for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
