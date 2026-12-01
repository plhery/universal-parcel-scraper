import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Courier Now's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'courier-now', provider: 'Courier Now', account: 'cnow' };

// No recognition: no detection rule offers Courier Now for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
