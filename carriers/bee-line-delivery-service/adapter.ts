import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Bee-Line Delivery Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'bee-line-delivery-service', provider: 'Bee-Line Delivery Service', account: 'beeline' };

// No recognition: no detection rule offers Bee-Line Delivery Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
