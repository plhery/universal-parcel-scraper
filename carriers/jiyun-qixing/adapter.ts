import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jiyun Qixing International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jiyun-qixing', 'Jiyun Qixing International Logistics', 'jyqx56.ollogistic.com', 2261);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
