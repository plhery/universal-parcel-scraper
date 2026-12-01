import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** River City Rush's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'river-city-rush', provider: 'River City Rush', account: 'rivercity' };

// No recognition: no detection rule offers River City Rush for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
