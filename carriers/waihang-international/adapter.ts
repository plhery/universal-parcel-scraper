import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Waihang International Logistics's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'waihang-international', provider: 'Waihang International Logistics', company: 'whgj56', port: 5902 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
