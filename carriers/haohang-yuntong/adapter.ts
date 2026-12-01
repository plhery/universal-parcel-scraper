import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Haohang Yuntong Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('haohang-yuntong', 'Haohang Yuntong Freight', 'halair.ollogistic.com', 840);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
