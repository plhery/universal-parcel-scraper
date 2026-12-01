import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** TME Logistics Innovation's tenant of IRIS, whose pages name the company `TME LOGISTICS INNOVATION`. */
export const TENANT: IrisTenant = { carrier: 'tme-logistics-innovation', provider: 'TME Logistics Innovation', host: 'eibar.factapp.es', agency: 'TME LOGISTICS INNOVATION' };

export const adapter = irisAdapter(TENANT);
