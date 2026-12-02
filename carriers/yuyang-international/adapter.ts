import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yuyang International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yuyang-international', 'Yuyang International Logistics', 'yygj.ollogistic.com', 1857);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
