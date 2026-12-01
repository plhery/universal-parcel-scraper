import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Dongang International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('dongang-international', 'Dongang International Logistics', 'dagj.ollogistic.com', 1795);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
