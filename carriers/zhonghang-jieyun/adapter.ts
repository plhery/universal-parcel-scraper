import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Zhonghang Jieyun International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('zhonghang-jieyun', 'Zhonghang Jieyun International Freight', 'zhjy.ollogistic.com', 2676);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
