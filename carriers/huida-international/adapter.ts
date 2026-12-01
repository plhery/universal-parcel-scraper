import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Huida International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('huida-international', 'Huida International Logistics', 'hdgj.ollogistic.com', 429);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
