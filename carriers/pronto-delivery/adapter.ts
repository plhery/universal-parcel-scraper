import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Pronto Delivery's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'pronto-delivery', provider: 'Pronto Delivery', host: 'pronto.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
