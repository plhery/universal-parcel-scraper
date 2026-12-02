import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shengjie Tongda International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('shengjie-tongda', 'Shengjie Tongda International Logistics', 'sj56.ollogistic.com', 1023);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
