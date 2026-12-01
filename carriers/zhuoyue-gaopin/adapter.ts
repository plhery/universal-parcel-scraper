import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Zhuoyue Gaopin International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('zhuoyue-gaopin', 'Zhuoyue Gaopin International Freight', 'zygj56.ollogistic.com', 974);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
