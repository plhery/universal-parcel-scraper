import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Paquexpress Urgente's tenant of IRIS, whose pages name the company `PAQUEXPRESS URGENTE`. */
export const TENANT: IrisTenant = { carrier: 'paquexpress-urgente', provider: 'Paquexpress Urgente', host: 'paquexpressurgente.factapp.es', agency: 'PAQUEXPRESS URGENTE' };

export const adapter = irisAdapter(TENANT);
