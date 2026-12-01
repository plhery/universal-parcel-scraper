import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Dongxin Yuntong International Freight's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'dongxin-yuntong', provider: 'Dongxin Yuntong International Freight', company: 'dx56', port: 5802 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
