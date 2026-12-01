import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Prestige Expeditors's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'prestige-expeditors', provider: 'Prestige Expeditors', account: 'prestigeexpeditors' };

// No recognition: no detection rule offers Prestige Expeditors for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
