import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yongcheng International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yongcheng-international', 'Yongcheng International Logistics', 'zjycgj.ollogistic.com', 4110);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
