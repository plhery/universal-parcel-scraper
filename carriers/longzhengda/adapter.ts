import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Longzhengda International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('longzhengda', 'Longzhengda International Logistics', 'lzd999.ollogistic.com', 526);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
