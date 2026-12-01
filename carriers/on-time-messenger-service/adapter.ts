import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** On Time Messenger Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'on-time-messenger-service', provider: 'On Time Messenger Service', account: 'ontime' };

// No recognition: no detection rule offers On Time Messenger Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
