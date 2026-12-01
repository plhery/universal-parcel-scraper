import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** TEN Mensajería Integral's tenant of IRIS, whose pages name the company `TEN Mensajería Integral`. */
export const TENANT: IrisTenant = { carrier: 'ten-mensajeria', provider: 'TEN Mensajería Integral', host: 'tenmensajeria.factapp.es', agency: 'TEN Mensajería Integral' };

export const adapter = irisAdapter(TENANT);
