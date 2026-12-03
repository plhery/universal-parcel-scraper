import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** JDG Cargo's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'jdg-cargo', provider: 'JDG Cargo', host: 'jdgcargo.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
