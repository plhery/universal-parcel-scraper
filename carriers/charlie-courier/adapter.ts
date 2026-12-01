import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Charlie Courier Service's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'charlie-courier', provider: 'Charlie Courier Service', host: 'charliecourier.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
