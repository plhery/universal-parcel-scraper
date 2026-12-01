import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Airport Courier Service's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'airport-courier-service', provider: 'Airport Courier Service', host: 'acs.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
