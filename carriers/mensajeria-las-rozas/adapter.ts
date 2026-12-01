import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Mensajería Las Rozas's tenant of IRIS, whose pages name the company `Mensajeria las Rosas`. */
export const TENANT: IrisTenant = { carrier: 'mensajeria-las-rozas', provider: 'Mensajería Las Rozas', host: 'express360.factapp.es', agency: 'Mensajeria las Rosas' };

export const adapter = irisAdapter(TENANT);
