import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Cardinal Messenger's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'cardinal-messenger', provider: 'Cardinal Messenger', account: 'cardinalmessenger' };

// No recognition: no detection rule offers Cardinal Messenger for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
