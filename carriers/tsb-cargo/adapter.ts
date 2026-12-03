import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** TSB Cargo's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'tsb-cargo', provider: 'TSB Cargo', host: 'tsbcargo.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
