import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yushunda International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yushunda', 'Yushunda International Logistics', 'yushunda.ollogistic.com', 2655);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
