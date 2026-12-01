import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Priority Dispatch's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'priority-dispatch', provider: 'Priority Dispatch', account: 'prioritydispatch' };

// No recognition: no detection rule offers Priority Dispatch for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
