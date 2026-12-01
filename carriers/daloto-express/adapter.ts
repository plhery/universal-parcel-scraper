import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Daloto Express's tenant of IRIS, whose pages name the company `DALOTO EXPRESS`. */
export const TENANT: IrisTenant = { carrier: 'daloto-express', provider: 'Daloto Express', host: 'daloto.factapp.es', agency: 'DALOTO EXPRESS' };

export const adapter = irisAdapter(TENANT);
