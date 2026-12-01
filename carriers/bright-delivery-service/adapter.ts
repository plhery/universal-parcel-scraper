import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Bright Delivery Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'bright-delivery-service', provider: 'Bright Delivery Service', account: 'bright' };

// No recognition: no detection rule offers Bright Delivery Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
