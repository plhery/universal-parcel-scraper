import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Wayne Cargo España's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'wayne-cargo-spain', provider: 'Wayne Cargo España', host: 'waynecargo.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
