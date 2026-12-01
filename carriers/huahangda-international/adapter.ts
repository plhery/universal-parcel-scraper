import type { AdapterFactory } from '../../core/adapter/index.js';
import { jiyunameiAdapter, type JiyunameiTenant } from '../feihu-logistics/jiyunamei.js';

/** Huahangda International Logistics's tenant of the jiyunamei.com platform, read as the platform's reply; no wording of its own has been seen. */
export const TENANT: JiyunameiTenant = { carrier: 'huahangda-international', provider: 'Huahangda International Logistics', company: 'hhd56', port: 5903 };

export const adapter: AdapterFactory = jiyunameiAdapter(TENANT);
