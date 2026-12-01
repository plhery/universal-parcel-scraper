import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Honza International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('honza-logistics', 'Honza International Logistics', 'honzalogistics.ollogistic.com', 760);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
