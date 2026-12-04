import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Encar Trading's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'encar-trading', provider: 'Encar Trading', host: 'encar.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
