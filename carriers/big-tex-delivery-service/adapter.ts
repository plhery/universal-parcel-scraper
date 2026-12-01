import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Big Tex Delivery Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'big-tex-delivery-service', provider: 'Big Tex Delivery Service', account: 'bigtex' };

// No recognition: no detection rule offers Big Tex Delivery Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
