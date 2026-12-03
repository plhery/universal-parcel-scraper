import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** La Fuente Cargo's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'la-fuente-cargo', provider: 'La Fuente Cargo', host: 'lafuentecargo.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
