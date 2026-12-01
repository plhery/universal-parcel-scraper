import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Apollo Couriers's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'apollo-couriers', provider: 'Apollo Couriers', account: 'apollo', branches: ['apollocouriers', 'dmg'] };

// No recognition: no detection rule offers Apollo Couriers for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
