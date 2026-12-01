import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Penn Star Transport's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'penn-star-transport', provider: 'Penn Star Transport', account: 'pennstar' };

// No recognition: no detection rule offers Penn Star Transport for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
