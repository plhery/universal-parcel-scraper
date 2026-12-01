import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** RS Express's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'rs-express', provider: 'RS Express', host: 'rsxpress.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
