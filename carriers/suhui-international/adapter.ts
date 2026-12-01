import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Suhui International Freight's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'suhui-international', provider: 'Suhui International Freight', company: 'suhui2016', port: 5802 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
