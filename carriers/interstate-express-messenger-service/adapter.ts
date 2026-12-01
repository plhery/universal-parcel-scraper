import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Interstate Express Messenger Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'interstate-express-messenger-service', provider: 'Interstate Express Messenger Service', account: 'iexdenver' };

// No recognition: no detection rule offers Interstate Express Messenger Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
