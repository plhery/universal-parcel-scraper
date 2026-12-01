import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** PackDone's tenant of IRIS, whose pages name the company `Pack Done`. */
export const TENANT: IrisTenant = { carrier: 'pack-done', provider: 'PackDone', host: 'packdone.factapp.es', agency: 'Pack Done' };

export const adapter = irisAdapter(TENANT);
