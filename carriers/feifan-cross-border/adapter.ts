import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Feifan Cross-Border Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('feifan-cross-border', 'Feifan Cross-Border Logistics', 'ffex56.ollogistic.com', 2080);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
