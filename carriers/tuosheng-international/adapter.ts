import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Tuosheng International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('tuosheng-international', 'Tuosheng International Logistics', 'tsgj.ollogistic.com', 467);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
