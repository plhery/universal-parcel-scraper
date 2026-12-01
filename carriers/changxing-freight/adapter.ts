import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Changxing Freight Forwarding's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'changxing-freight', provider: 'Changxing Freight Forwarding', company: 'cxexp', port: 5903 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
