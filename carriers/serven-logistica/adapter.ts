import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Serven Logística's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'serven-logistica', provider: 'Serven Logística', host: 'servenlogistica.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
