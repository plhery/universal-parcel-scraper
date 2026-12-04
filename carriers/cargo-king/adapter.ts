import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Cargo King's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'cargo-king', provider: 'Cargo King', host: 'cargoking.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
