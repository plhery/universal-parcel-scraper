import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** The Courier Company's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'the-courier-company', provider: 'The Courier Company', host: 'couriergurus.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
