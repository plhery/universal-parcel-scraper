import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Yifei Yida International Logistics's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'yifei-yida', provider: 'Yifei Yida International Logistics', company: 'yfyd', port: 5902 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
