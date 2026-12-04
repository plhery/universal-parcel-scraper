import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Mondo Logistics's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'mondo-logistics', provider: 'Mondo Logistics', host: 'mondologistics.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
