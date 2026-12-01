import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Quick Messenger Service's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'quick-messenger-service', provider: 'Quick Messenger Service', host: 'qms.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
