import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Zhanfei International Freight's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'zhanfei-international', provider: 'Zhanfei International Freight', company: 'szzh', port: 5902 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
