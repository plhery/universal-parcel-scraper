import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Repack Sierra's tenant of IRIS, whose pages name the company `REPACKSIERRA`. */
export const TENANT: IrisTenant = { carrier: 'repack-sierra', provider: 'Repack Sierra', host: 'sierra.factapp.es', agency: 'REPACKSIERRA' };

export const adapter = irisAdapter(TENANT);
