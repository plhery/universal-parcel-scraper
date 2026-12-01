import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** MMS Courier's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'mms-courier', provider: 'MMS Courier', account: 'mms' };

// No recognition: no detection rule offers MMS Courier for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
