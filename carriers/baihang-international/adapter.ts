import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Baihang International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('baihang-international', 'Baihang International Logistics', 'bh56.ollogistic.com', 253);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
