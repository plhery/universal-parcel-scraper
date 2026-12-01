import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Gold Cross Courier's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'gold-cross-courier', provider: 'Gold Cross Courier', account: 'purplemountain' };

// No recognition: no detection rule offers Gold Cross Courier for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
