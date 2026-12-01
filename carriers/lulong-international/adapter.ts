import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Lulong International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('lulong-international', 'Lulong International Logistics', 'llgj.ollogistic.com', 447);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
