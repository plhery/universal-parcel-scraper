import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Waltco's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'waltco', provider: 'Waltco', account: 'waltco' };

// No recognition: no detection rule offers Waltco for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
