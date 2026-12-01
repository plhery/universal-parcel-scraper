import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Rush 24/7 Courier's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'rush-247-courier', provider: 'Rush 24/7 Courier', account: 'rush247' };

// No recognition: no detection rule offers Rush 24/7 Courier for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
