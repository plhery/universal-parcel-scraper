import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Data Rush's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'data-rush', provider: 'Data Rush', host: 'datarush.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
