import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Wusuda International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('wusuda-international', 'Wusuda International Logistics', '091912.ollogistic.com', 4032);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
