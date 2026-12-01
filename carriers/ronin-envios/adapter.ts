import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Ronin Envíos's tenant of IRIS, whose pages name the company `RONIN ENVIOS`. */
export const TENANT: IrisTenant = { carrier: 'ronin-envios', provider: 'Ronin Envíos', host: 'ronin.factapp.es', agency: 'RONIN ENVIOS' };

export const adapter = irisAdapter(TENANT);
