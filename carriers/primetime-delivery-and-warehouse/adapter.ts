import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Primetime Delivery & Warehouse's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'primetime-delivery-and-warehouse', provider: 'Primetime Delivery & Warehouse', account: 'primetime' };

// No recognition: no detection rule offers Primetime Delivery & Warehouse for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
