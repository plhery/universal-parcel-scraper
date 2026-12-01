import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** ParcelFly's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'parcelfly', provider: 'ParcelFly', company: 'parcelfly', port: 5903 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
