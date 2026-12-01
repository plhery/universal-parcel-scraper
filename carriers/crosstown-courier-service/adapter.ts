import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Crosstown Courier Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'crosstown-courier-service', provider: 'Crosstown Courier Service', account: 'crosstowncourier' };

// No recognition: no detection rule offers Crosstown Courier Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
