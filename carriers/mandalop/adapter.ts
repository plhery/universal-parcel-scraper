import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Mandalop's tenant of IRIS, whose pages name the company `Mandalop`. */
export const TENANT: IrisTenant = { carrier: 'mandalop', provider: 'Mandalop', host: 'mandalop.factapp.es', agency: 'Mandalop' };

export const adapter = irisAdapter(TENANT);
