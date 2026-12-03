import { multitrackAdapter, type MultitrackTenant } from './multitrack.js';
import { scanStage } from './status.js';

/** Calidex's TrackingPremium host, which serves its tracking page and the search the page's script makes. */
export const TENANT: MultitrackTenant = {
  carrier: 'calidex-courier', provider: 'calidex-courier', name: 'Calidex', host: 'calidex.multitrack.trackingpremium.us', stage: scanStage,
};

export const adapter = multitrackAdapter(TENANT);
