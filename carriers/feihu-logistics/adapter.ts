import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from './jiyunamei.js';

/** Feihu Logistics's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'feihu-logistics', provider: 'Feihu Logistics', company: 'dgfhwl', port: 5902 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
