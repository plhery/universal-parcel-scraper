import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Changda Cross-Border Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('changda-cross-border', 'Changda Cross-Border Logistics', 'cdkj.ollogistic.com', 1410);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
