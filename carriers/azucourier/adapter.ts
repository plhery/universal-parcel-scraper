import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Azucourier's tenant of IRIS, whose pages name the company `AZUCOURIER`. */
export const TENANT: IrisTenant = { carrier: 'azucourier', provider: 'Azucourier', host: 'azucourier.factapp.es', agency: 'AZUCOURIER' };

export const adapter = irisAdapter(TENANT);
