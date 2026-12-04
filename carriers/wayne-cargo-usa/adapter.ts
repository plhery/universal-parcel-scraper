import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Wayne Cargo USA's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'wayne-cargo-usa', provider: 'Wayne Cargo USA', host: 'waynecargollc.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
