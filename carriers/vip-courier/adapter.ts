import { irisAdapter, type IrisTenant } from '../mundi-express/iris.js';

/** Vip Courier's tenant of IRIS, whose pages name the company `Vip Courier`. */
export const TENANT: IrisTenant = { carrier: 'vip-courier', provider: 'Vip Courier', host: 'vipcourier.factapp.es', agency: 'Vip Courier' };

export const adapter = irisAdapter(TENANT);
