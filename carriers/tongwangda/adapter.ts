import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Tongwangda International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('tongwangda', 'Tongwangda International Logistics', 'twd.ollogistic.com', 1151);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
