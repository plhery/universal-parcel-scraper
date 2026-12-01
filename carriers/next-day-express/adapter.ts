import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Next Day Express's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'next-day-express', provider: 'Next Day Express', account: 'nde' };

// No recognition: no detection rule offers Next Day Express for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
