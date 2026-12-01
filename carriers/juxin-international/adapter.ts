import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Juxin International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('juxin-international', 'Juxin International Logistics', 'jxgj56.ollogistic.com', 893);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
