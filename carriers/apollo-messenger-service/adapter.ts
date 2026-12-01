import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Apollo Messenger Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'apollo-messenger-service', provider: 'Apollo Messenger Service', account: 'ams' };

// No recognition: no detection rule offers Apollo Messenger Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
