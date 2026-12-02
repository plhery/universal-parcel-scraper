import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xinyongheng International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xinyongheng', 'Xinyongheng International Freight', 'xyhwl.ollogistic.com', 403);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
