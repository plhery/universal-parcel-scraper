import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Prestige Delivery Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'prestige-delivery-service', provider: 'Prestige Delivery Service', account: 'prestige' };

// No recognition: no detection rule offers Prestige Delivery Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
