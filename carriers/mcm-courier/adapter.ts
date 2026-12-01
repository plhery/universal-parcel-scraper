import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** MCM Courier's tenant of IRIS, whose pages name the company `MCM Courier`. */
export const TENANT: IrisTenant = { carrier: 'mcm-courier', provider: 'MCM Courier', host: 'mcmcourier.factapp.es', agency: 'MCM Courier' };

export const adapter = irisAdapter(TENANT);
