import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** 5th Dimension Logistix's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: '5th-dimension-logistix', provider: '5th Dimension Logistix', account: '5dmlx' };

// No recognition: no detection rule offers 5th Dimension Logistix for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
