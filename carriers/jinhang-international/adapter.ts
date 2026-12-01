import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jinhang International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jinhang-international', 'Jinhang International Logistics', 'jhgj.ollogistic.com', 283);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
