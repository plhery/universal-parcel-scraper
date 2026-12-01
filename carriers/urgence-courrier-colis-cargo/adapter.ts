import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Urgence Courrier Colis Cargo's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'urgence-courrier-colis-cargo', provider: 'Urgence Courrier Colis Cargo', host: 'medexpress.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
