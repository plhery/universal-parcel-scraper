import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** PACEX's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'pacex', provider: 'PACEX', host: 'pacex.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
