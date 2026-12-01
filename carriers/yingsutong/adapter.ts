import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yingsutong International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yingsutong', 'Yingsutong International Logistics', 'yst.ollogistic.com', 1672);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
