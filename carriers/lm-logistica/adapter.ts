import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** LM Logística's tenant of IRIS, whose pages name the company `LM LOGISTICA`. */
export const TENANT: IrisTenant = { carrier: 'lm-logistica', provider: 'LM Logística', host: 'milladoiro.factapp.es', agency: 'LM LOGISTICA' };

export const adapter = irisAdapter(TENANT);
