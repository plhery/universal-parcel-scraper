import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Power House Courier's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'power-house-courier', provider: 'Power House Courier', account: 'powerhouse' };

// No recognition: no detection rule offers Power House Courier for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
