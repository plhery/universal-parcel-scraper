import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Vilaolimpica's tenant of IRIS, whose pages name the company `VILANOVA`. */
export const TENANT: IrisTenant = { carrier: 'vilaolimpica', provider: 'Vilaolimpica', host: 'vilanova.factapp.es', agency: 'VILANOVA' };

export const adapter = irisAdapter(TENANT);
