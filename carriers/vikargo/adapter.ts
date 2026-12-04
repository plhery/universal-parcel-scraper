import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Vikargo's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'vikargo', provider: 'Vikargo', host: 'vikargo.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
