import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** F&G Truck & Crane's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'f-and-g-truck-and-crane', provider: 'F&G Truck & Crane', host: 'fgdelivery.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
