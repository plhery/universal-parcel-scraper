import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Unovy International Supply Chain's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'unovy-supply-chain', provider: 'Unovy International Supply Chain', company: 'unovy56', port: 5903 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
