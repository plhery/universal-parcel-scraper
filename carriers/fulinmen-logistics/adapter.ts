import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Fulinmen Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('fulinmen-logistics', 'Fulinmen Logistics', 'flmwl.ollogistic.com', 161);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
