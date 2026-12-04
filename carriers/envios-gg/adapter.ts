import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Envíos G&G's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'envios-gg', provider: 'Envíos G&G', host: 'enviosgg.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
