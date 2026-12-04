import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** OPS Cargo's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'ops-cargo', provider: 'OPS Cargo', host: 'opscargo.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
