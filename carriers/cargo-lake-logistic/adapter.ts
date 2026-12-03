import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Cargo Lake Logistic's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'cargo-lake-logistic', provider: 'Cargo Lake Logistic', host: 'cargolakelogistic.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
