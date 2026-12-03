import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Mia Tuya's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'mia-tuya', provider: 'Mia Tuya', host: 'miatuyasales.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
