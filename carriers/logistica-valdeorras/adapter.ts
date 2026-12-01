import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Logística Valdeorras's tenant of IRIS, whose pages name the company `LOGÍSTICA VALDEORRAS`. */
export const TENANT: IrisTenant = { carrier: 'logistica-valdeorras', provider: 'Logística Valdeorras', host: 'obarco.factapp.es', agency: 'LOGÍSTICA VALDEORRAS' };

export const adapter = irisAdapter(TENANT);
