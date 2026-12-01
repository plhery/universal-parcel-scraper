import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Meiyu International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('meiyu-international', 'Meiyu International Logistics', 'mygj.ollogistic.com', 510);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
