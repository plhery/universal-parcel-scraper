import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** ERC Delivery Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'erc-delivery-service', provider: 'ERC Delivery Service', account: 'erc' };

// No recognition: no detection rule offers ERC Delivery Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
