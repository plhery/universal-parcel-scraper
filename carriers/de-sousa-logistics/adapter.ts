import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** De Sousa Logistics's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'de-sousa-logistics', provider: 'De Sousa Logistics', host: 'desousalogistics.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
