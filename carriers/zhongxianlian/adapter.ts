import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xiamen Zhongxianlian International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('zhongxianlian', 'Xiamen Zhongxianlian International Freight', 'zxl.ollogistic.com', 1262);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
