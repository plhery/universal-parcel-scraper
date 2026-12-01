import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Qianfan International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('qianfan-international', 'Qianfan International Logistics', 'qf56.ollogistic.com', 2330);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
