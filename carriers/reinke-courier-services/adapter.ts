import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Reinke Courier Services' account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'reinke-courier-services', provider: 'Reinke Courier Services', host: 'reinkecourier.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
