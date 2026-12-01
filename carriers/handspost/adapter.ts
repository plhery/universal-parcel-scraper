import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Handspost International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('handspost', 'Handspost International Logistics', 'handspost.ollogistic.com', 1306);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
