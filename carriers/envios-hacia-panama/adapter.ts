import { multitrackAdapter, type MultitrackTenant } from '../calidex-courier/multitrack.js';

/** Envíos hacia Panamá's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = { carrier: 'envios-hacia-panama', provider: 'Envíos hacia Panamá', host: 'ehp.multitrack.trackingpremium.us' };

export const adapter = multitrackAdapter(TENANT);
