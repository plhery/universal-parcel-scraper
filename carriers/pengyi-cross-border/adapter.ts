import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Pengyi Cross-Border Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('pengyi-cross-border', 'Pengyi Cross-Border Logistics', 'pykj.ollogistic.com', 80);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
