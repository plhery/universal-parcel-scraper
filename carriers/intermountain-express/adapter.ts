import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** InterMountain Express's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'intermountain-express', provider: 'InterMountain Express', host: 'intex.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
