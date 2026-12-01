import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xingyi International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xingyi-international', 'Xingyi International Logistics', '360506.ollogistic.com', 4145);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
