import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jingxiangda International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jingxiangda', 'Jingxiangda International Freight', 'jxd56.ollogistic.com', 1694);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
