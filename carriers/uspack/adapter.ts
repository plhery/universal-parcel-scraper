import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** USPack's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'uspack', provider: 'USPack', account: 'gouspack', branches: ['fleetgistics', 'networkexpress'] };

// No recognition: no detection rule offers USPack for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
