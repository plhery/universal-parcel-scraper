import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Transport Levasse's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'transport-levasse', provider: 'Transport Levasse', host: 'transportlevasse.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
