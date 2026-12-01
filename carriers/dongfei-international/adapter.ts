import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Dongfei International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('dongfei-international', 'Dongfei International Logistics', 'dongfeiwuliu.ollogistic.com', 1725);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
