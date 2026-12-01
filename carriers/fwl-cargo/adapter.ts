import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** FWL Cargo's tenant of IRIS, whose pages name the company `FWL CARGO`. */
export const TENANT: IrisTenant = { carrier: 'fwl-cargo', provider: 'FWL Cargo', host: 'fwlcargo.factapp.es', agency: 'FWL CARGO' };

export const adapter = irisAdapter(TENANT);
