import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Cargo2Lagos's TrackingPremium host, which serves its tracking page in English and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'cargo2lagos', provider: 'Cargo2Lagos', host: 'cargo2lagos.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
