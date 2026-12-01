import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** ADL Delivery's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'adl-delivery', provider: 'ADL Delivery', host: 'adlfinalmile.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
