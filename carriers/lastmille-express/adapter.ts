import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Lastmille Express's tenant of IRIS, whose pages name the company `LASTMILLE EXPRESS LOGISTICA Y TRANSPORTE, S.L.`. */
export const TENANT: IrisTenant = { carrier: 'lastmille-express', provider: 'Lastmille Express', host: 'empaqueta2.factapp.es', agency: 'LASTMILLE EXPRESS LOGISTICA Y TRANSPORTE, S.L.' };

export const adapter = irisAdapter(TENANT);
