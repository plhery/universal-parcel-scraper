import { ecourierAdapter, type EcourierTenant } from '../promed-delivery/ecourier.js';

/** VeLOX Express's tracker on e-Courier. */
export const TENANT: EcourierTenant = { carrier: 'velox-express', provider: 'VeLOX Express', account: 'velox' };

// No recognition: no detection rule offers VeLOX Express for a number, so preflight never asks it.
export const adapter = ecourierAdapter(TENANT);
