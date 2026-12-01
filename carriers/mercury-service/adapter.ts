import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Mercury Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'mercury-service', provider: 'Mercury Service', account: 'mercury' };

// No recognition: no detection rule offers Mercury Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
