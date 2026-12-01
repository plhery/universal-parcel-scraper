import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Yida International Logistics's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'yida-international', provider: 'Yida International Logistics', company: 'dgyd', port: 5903 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
