import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Zhongyi International Supply Chain's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'zhongyi-supply-chain', provider: 'Zhongyi International Supply Chain', company: 'szzy56', port: 5802 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
