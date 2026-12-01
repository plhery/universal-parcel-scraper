import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Baijiade International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('baijiade', 'Baijiade International Logistics', 'bacardicn.ollogistic.com', 13);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
