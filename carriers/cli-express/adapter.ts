import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Cli Express's tenant of IRIS, whose pages name the company `CLIEXPRESS`. */
export const TENANT: IrisTenant = { carrier: 'cli-express', provider: 'Cli Express', host: 'cliexpress.factapp.es', agency: 'CLIEXPRESS' };

export const adapter = irisAdapter(TENANT);
