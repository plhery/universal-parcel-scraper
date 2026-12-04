import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Quizhpi Express's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'quizhpi-express', provider: 'Quizhpi Express', host: 'quizhpiexpress.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
