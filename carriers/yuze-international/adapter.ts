import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yuze International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yuze-international', 'Yuze International Logistics', '235339.ollogistic.com', 4059);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
