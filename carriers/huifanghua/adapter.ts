import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Huifanghua International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('huifanghua', 'Huifanghua International Logistics', 'hfh.ollogistic.com', 1287);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
