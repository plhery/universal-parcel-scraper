import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Kaiyi International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('kaiyi-international', 'Kaiyi International Logistics', 'ky56.ollogistic.com', 2128);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
