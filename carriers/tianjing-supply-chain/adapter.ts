import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Tianjing Supply Chain's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'tianjing-supply-chain', provider: 'Tianjing Supply Chain', company: 'cntj56', port: 5802 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
