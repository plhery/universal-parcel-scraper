import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Chenfeiyang International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('chenfeiyang', 'Chenfeiyang International Logistics', 'cfy56.ollogistic.com', 1338);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
