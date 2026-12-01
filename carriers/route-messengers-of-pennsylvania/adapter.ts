import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Route Messengers of Pennsylvania's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'route-messengers-of-pennsylvania', provider: 'Route Messengers of Pennsylvania', account: 'rmp' };

// No recognition: no detection rule offers Route Messengers of Pennsylvania for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
