import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** ATL Courier's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'atl-courier', provider: 'ATL Courier', host: 'atlcourier.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
