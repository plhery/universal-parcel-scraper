import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Fengyunda International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('fengyunda-freight', 'Fengyunda International Freight', 'fyd168.ollogistic.com', 2598);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
