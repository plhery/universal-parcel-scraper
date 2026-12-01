import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** A1 Sameday's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'a1-sameday', provider: 'A1 Sameday', account: 'a1express' };

// No recognition: no detection rule offers A1 Sameday for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
