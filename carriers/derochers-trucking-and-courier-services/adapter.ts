import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** DeRochers Trucking & Courier Services's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'derochers-trucking-and-courier-services', provider: 'DeRochers Trucking & Courier Services', account: 'dtcs' };

// No recognition: no detection rule offers DeRochers Trucking & Courier Services for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
