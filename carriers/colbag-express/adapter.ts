import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Colbag Express's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'colbag-express', provider: 'Colbag Express', host: 'colombiabagexpress.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
