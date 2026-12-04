import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Envíos hacia Guatemala's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'envios-hacia-guatemala', provider: 'Envíos hacia Guatemala', host: 'ehg.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
