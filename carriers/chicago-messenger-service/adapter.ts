import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Chicago Messenger Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'chicago-messenger-service', provider: 'Chicago Messenger Service', account: 'chicago' };

// No recognition: no detection rule offers Chicago Messenger Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
