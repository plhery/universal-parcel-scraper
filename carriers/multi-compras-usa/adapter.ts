import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Multi Compras USA's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'multi-compras-usa', provider: 'Multi Compras USA', host: 'multicomprasusa.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
