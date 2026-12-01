import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Wanguo Yuntong International Freight's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'wanguo-yuntong', provider: 'Wanguo Yuntong International Freight', company: 'khwy', port: 5802 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
