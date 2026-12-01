import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Hongbang Cross-Border E-commerce Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('hongbang-cross-border', 'Hongbang Cross-Border E-commerce Logistics', 'hbkjsz.ollogistic.com', 377);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
