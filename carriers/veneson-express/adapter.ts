import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Veneson Express's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'veneson-express', provider: 'Veneson Express', host: 'venesonexpress.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
