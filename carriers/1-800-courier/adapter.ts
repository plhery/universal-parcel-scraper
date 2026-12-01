import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** 1-800 Courier's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: '1-800-courier', provider: '1-800 Courier', account: '1800courier' };

// No recognition: no detection rule offers 1-800 Courier for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
