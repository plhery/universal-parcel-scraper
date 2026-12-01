import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** ExpressIt Delivery's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'expressit-delivery', provider: 'ExpressIt Delivery', account: 'expressit' };

// No recognition: no detection rule offers ExpressIt Delivery for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
