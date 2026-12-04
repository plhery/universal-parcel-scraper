import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Inbox Logistic's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'inbox-logistic', provider: 'Inbox Logistic', host: 'inbox.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
