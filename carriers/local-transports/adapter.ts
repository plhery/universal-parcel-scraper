import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Local Transports' account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'local-transports', provider: 'Local Transports', host: 'localtransports.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
