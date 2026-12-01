import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Xinli Freight Forwarding's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'xinli-freight', provider: 'Xinli Freight Forwarding', company: 'xinli', port: 5903 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
