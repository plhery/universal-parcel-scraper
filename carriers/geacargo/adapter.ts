import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Geacargo's tenant of IRIS, whose pages name the company `GEACARGO, S.L.`. */
export const TENANT: IrisTenant = { carrier: 'geacargo', provider: 'Geacargo', host: 'geacargo.factapp.es', agency: 'GEACARGO, S.L.' };

export const adapter = irisAdapter(TENANT);
