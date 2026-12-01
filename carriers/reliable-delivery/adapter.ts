import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Reliable Delivery's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'reliable-delivery', provider: 'Reliable Delivery', account: 'reliabledelivery' };

// No recognition: no detection rule offers Reliable Delivery for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
