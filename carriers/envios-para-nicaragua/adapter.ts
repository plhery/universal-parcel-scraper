import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Envíos para Nicaragua's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'envios-para-nicaragua', provider: 'Envíos para Nicaragua', host: 'enviosparanicaragua.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
