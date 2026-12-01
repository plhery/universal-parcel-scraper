import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Courrier SLR's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'courrier-slr', provider: 'Courrier SLR', host: 'courrierslr.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
