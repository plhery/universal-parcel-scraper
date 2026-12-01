import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shenzhen Shenghang International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('shenzhen-shenghang', 'Shenzhen Shenghang International Freight', 'shgj.ollogistic.com', 1070);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
