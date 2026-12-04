import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Halcón Global Cargo's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'halcon-global-cargo', provider: 'Halcón Global Cargo', host: 'halconglobalc.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
