import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Granite State Shuttle Service's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'granite-state-shuttle-service', provider: 'Granite State Shuttle Service', account: 'granitestate' };

// No recognition: no detection rule offers Granite State Shuttle Service for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
