import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Zhitong Supply Chain's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'zhitong-supply-chain', provider: 'Zhitong Supply Chain', company: 'ztscp', port: 5903 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
