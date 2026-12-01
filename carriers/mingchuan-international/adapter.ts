import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Mingchuan International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('mingchuan-international', 'Mingchuan International Logistics', 'mcgj.ollogistic.com', 2429);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
