import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Traigotodo's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'traigotodo', provider: 'Traigotodo', host: 'traigotodo.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
