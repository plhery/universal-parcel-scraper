import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Zhongqi International Freight's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'zhongqi-international', provider: 'Zhongqi International Freight', company: 'szzq', port: 5903 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
