import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Zhongyida Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('zhongyida', 'Zhongyida Logistics', 'zyd56.ollogistic.com', 2821);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
