import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Eastern Medical Courier's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'eastern-medical-courier', provider: 'Eastern Medical Courier', account: 'emc' };

// No recognition: no detection rule offers Eastern Medical Courier for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
