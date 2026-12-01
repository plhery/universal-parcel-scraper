import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** NovaXpress's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'novaxpress', provider: 'NovaXpress', host: 'nxp.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
