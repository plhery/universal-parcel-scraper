import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Hotline Delivery Systems's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'hotline-delivery-systems', provider: 'Hotline Delivery Systems', account: 'hotline' };

// No recognition: no detection rule offers Hotline Delivery Systems for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
