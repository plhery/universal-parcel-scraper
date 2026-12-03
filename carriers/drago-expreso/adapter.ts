import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Drago Expreso's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'drago-expreso', provider: 'Drago Expreso', host: 'dragoexpreso.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
