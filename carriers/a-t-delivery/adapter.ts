import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** A&T Delivery's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'a-t-delivery', provider: 'A&T Delivery', account: 'atdelivery' };

// No recognition: no detection rule offers A&T Delivery for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
