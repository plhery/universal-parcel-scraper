import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** AngelsXpress's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'angelsxpress', provider: 'AngelsXpress', account: 'angelsxpress' };

// No recognition: no detection rule offers AngelsXpress for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
