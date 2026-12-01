import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** AMPM Courier Services's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'ampm-courier', provider: 'AMPM Courier Services', account: 'ampm' };

// No recognition: no detection rule offers AMPM Courier Services for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
