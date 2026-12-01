import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Dixin International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('dixin-international', 'Dixin International Logistics', 'dxgj56.ollogistic.com', 2439);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
