import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Package Express's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'package-express', provider: 'Package Express', host: 'packageexpress.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
