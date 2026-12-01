import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Lekuai Logistics's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'lekuai-logistics', provider: 'Lekuai Logistics', company: 'lefex', port: 5902 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
