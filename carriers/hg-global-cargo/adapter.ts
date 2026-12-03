import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** HG Global Cargo's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'hg-global-cargo', provider: 'HG Global Cargo', host: 'hgglobalcargo.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
