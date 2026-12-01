import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** CourierNet's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'couriernet', provider: 'CourierNet', account: 'couriernet' };

// No recognition: no detection rule offers CourierNet for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
