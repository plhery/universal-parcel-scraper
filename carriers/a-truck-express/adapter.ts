import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** A Truck Express's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'a-truck-express', provider: 'A Truck Express', account: 'atruck' };

// No recognition: no detection rule offers A Truck Express for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
