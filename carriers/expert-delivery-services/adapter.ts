import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Expert Delivery Services's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'expert-delivery-services', provider: 'Expert Delivery Services', account: 'eds' };

// No recognition: no detection rule offers Expert Delivery Services for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
