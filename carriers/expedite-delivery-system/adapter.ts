import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Expedite Delivery System's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'expedite-delivery-system', provider: 'Expedite Delivery System', host: 'expeditedelivers.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
