import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** American Expediting's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'american-expediting', provider: 'American Expediting', host: 'amexpediting.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
