import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** Atlas Express Courier's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'atlas-express-courier', provider: 'Atlas Express Courier', account: 'atlasworldexp' };

// No recognition: no detection rule offers Atlas Express Courier for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
