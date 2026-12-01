import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Transporte Urgente Jaén's tenant of IRIS, whose pages name the company `TRANSPORTE URGENTE JAEN`. */
export const TENANT: IrisTenant = { carrier: 'transporte-urgente-jaen', provider: 'Transporte Urgente Jaén', host: 'jaen.factapp.es', agency: 'TRANSPORTE URGENTE JAEN' };

export const adapter = irisAdapter(TENANT);
