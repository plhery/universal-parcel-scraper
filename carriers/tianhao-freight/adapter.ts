import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Zhongshan Tianhao International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('tianhao-freight', 'Zhongshan Tianhao International Freight', 'tianhao.ollogistic.com', 1656);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
