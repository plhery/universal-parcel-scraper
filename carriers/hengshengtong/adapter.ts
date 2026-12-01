import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Hengshengtong Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('hengshengtong', 'Hengshengtong Logistics', 'szhst56.ollogistic.com', 3256);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
