import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** Caduceus Medical Logistics' account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'caduceus-medical-logistics', provider: 'Caduceus Medical Logistics', host: 'caduceusml.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
