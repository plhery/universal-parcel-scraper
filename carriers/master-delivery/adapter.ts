import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Master Delivery's TrackingPremium host, which serves its tracking page in English and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'master-delivery', provider: 'Master Delivery', host: 'masterdelivery.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
