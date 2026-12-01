import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Direct Couriers Inc's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'direct-couriers-inc', provider: 'Direct Couriers Inc', account: 'directcouriers' };

// No recognition: no detection rule offers Direct Couriers Inc for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
