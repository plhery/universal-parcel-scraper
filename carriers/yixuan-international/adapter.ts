import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yixuan International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yixuan-international', 'Yixuan International Logistics', 'yixuan.ollogistic.com', 802);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
