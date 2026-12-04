import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** UnitedBox's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'unitedbox', provider: 'UnitedBox', host: 'unitedbox.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
