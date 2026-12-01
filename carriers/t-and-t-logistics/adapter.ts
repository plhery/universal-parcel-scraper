import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** T&T Logistics' account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 't-and-t-logistics', provider: 'T&T Logistics', host: 'ttlogisticsllc.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
