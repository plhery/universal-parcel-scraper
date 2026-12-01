import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Smart Delivery Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'smart-delivery-service', provider: 'Smart Delivery Service', account: 'smartdfw', branches: ['benco'] };

// No recognition: no detection rule offers Smart Delivery Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
