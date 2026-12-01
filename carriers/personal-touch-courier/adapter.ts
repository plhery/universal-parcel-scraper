import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Personal Touch Courier's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'personal-touch-courier', provider: 'Personal Touch Courier', host: 'personaltouchcourier.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
