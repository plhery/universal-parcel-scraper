import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Gero Group Time's tenant of IRIS, whose pages name the company `Gero Group Time`. */
export const TENANT: IrisTenant = { carrier: 'gero-group-time', provider: 'Gero Group Time', host: 'mensallera91.factapp.es', agency: 'Gero Group Time' };

export const adapter = irisAdapter(TENANT);
