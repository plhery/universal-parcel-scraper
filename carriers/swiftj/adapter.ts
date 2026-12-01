import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Swiftj International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('swiftj', 'Swiftj International Logistics', 'swiftj.ollogistic.com', 3552);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
