import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** A-1 Delivery's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'a-1-delivery', provider: 'A-1 Delivery', host: 'a1delivery.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
