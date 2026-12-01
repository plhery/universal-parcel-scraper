import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Variney Logística's tenant of IRIS, whose pages name the company `Variney Logistica Y Servicios S.L.`. */
export const TENANT: IrisTenant = { carrier: 'variney-logistica', provider: 'Variney Logística', host: 'variney.factapp.es', agency: 'Variney Logistica Y Servicios S.L.' };

export const adapter = irisAdapter(TENANT);
