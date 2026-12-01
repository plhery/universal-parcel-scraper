import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Am-Plus Services's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'am-plus-services', provider: 'Am-Plus Services', account: 'amplusserv' };

// No recognition: no detection rule offers Am-Plus Services for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
