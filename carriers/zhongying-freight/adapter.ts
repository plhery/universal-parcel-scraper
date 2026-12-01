import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Zhongying International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('zhongying-freight', 'Zhongying International Freight', 'zhongying.ollogistic.com', 1233);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
