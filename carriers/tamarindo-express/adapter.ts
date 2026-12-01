import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Tamarindo Express's tenant of IRIS, whose pages name the company `TamarindoExpress`. */
export const TENANT: IrisTenant = { carrier: 'tamarindo-express', provider: 'Tamarindo Express', host: 'tamarindo.factapp.es', agency: 'TamarindoExpress' };

export const adapter = irisAdapter(TENANT);
