import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Fowode International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('fowode-international', 'Fowode International Logistics', 'fwd56.ollogistic.com', 998);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
