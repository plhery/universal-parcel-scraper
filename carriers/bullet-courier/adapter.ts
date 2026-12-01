import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Bullet Courier's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'bullet-courier', provider: 'Bullet Courier', account: 'bullet' };

// No recognition: no detection rule offers Bullet Courier for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
