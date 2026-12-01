import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Blue Marble Global Services's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'blue-marble-global-services', provider: 'Blue Marble Global Services', account: 'bluemarble' };

// No recognition: no detection rule offers Blue Marble Global Services for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
