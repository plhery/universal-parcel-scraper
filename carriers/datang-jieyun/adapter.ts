import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Datang Jieyun International Logistics's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'datang-jieyun', provider: 'Datang Jieyun International Logistics', company: 'dtjy56', port: 5902 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
